// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AevumPayV4} from "./AevumPayV4.sol";

/// @title AevumSubscriptions
/// @author ModtDoctor Team
/// @notice Recurring tUSD8 payments for AevumPayV4: every period collects into a
///         fresh paid invoice with its own on-chain receipt.
/// @dev Companion to AevumPayV4 (wired once via `setSubscriptionsContract`). This
///      contract holds plan/subscription state only — it never holds funds.
///      A collect creates the period's invoice on AevumPayV4 (merchant as creator,
///      who consented by creating the plan here) and pays it in the same
///      transaction through V4's gated collect hooks, so every subscription
///      payment is a normal invoice payment: exact amount, `Paid` event, receipt
///      page, refundable by the merchant. Agent-funded subscriptions pass V4's
///      full agent rails at collect time (active chain, allowlist, gross spend,
///      auto-approve queue gate). Missed periods are forgiven, never stacked:
///      after a collect the schedule advances one interval, or to
///      `now + interval` when the subscription fell more than one period behind.
contract AevumSubscriptions is ReentrancyGuard {
    /// @notice A merchant's recurring-payment plan.
    struct Plan {
        address merchant;
        uint256 amount;
        uint64 intervalSeconds;
        string memo;
        bool active;
    }

    /// @notice One subscription to a plan. `agent` is address(0) for a human
    ///         subscription collected from `subscriber`'s allowance to AevumPayV4;
    ///         otherwise agent-funded (collects debit the agent chain gross).
    struct Subscription {
        uint256 planId;
        address subscriber;
        address agent;
        uint32 periodsPaid;
        uint32 maxPeriods; // 0 = until cancelled
        uint64 nextDueAt;
        bool active;
    }

    /// @dev Shortest subscription interval (testnet-friendly; production plans use days).
    uint64 internal constant MIN_PLAN_INTERVAL = 60;

    /// @notice The AevumPayV4 contract this companion settles through.
    AevumPayV4 public immutable pay;
    /// @notice The stablecoin (tUSD8), read from AevumPayV4 at construction.
    IERC20 public immutable token;

    mapping(uint256 planId => Plan plan) private _plans;
    uint256 private _planNonce;
    mapping(uint256 subId => Subscription sub) private _subscriptions;
    uint256 private _subNonce;

    event PlanCreated(uint256 indexed planId, address indexed merchant, uint256 amount, uint64 intervalSeconds);
    event PlanDeactivated(uint256 indexed planId);
    event Subscribed(uint256 indexed subId, uint256 indexed planId, address indexed subscriber, address agent);
    event SubscriptionCollected(uint256 indexed subId, bytes32 indexed invoiceId, uint32 period, uint256 amount);
    event SubscriptionCancelled(uint256 indexed subId);

    error ZeroAmount();
    error InvalidInterval();
    error PlanNotFound(uint256 planId);
    error PlanInactive(uint256 planId);
    error NotPlanMerchant(address caller, uint256 planId);
    error SubscriptionNotFound(uint256 subId);
    error SubscriptionInactive(uint256 subId);
    error SubscriptionNotDue(uint256 subId, uint64 nextDueAt);
    error SubscriptionComplete(uint256 subId);
    error InsufficientAllowance(address subscriber, uint256 required);
    error NotSubscriber(address caller, uint256 subId);

    constructor(AevumPayV4 pay_) {
        pay = pay_;
        token = pay_.token();
    }

    /// @notice Create a recurring-payment plan. The merchant is `msg.sender`.
    /// @param intervalSeconds Seconds between periods (minimum 60).
    function createPlan(uint256 amount, uint64 intervalSeconds, string calldata memo)
        external
        returns (uint256 planId)
    {
        if (amount == 0) revert ZeroAmount();
        if (intervalSeconds < MIN_PLAN_INTERVAL) revert InvalidInterval();
        planId = ++_planNonce;
        _plans[planId] =
            Plan({merchant: msg.sender, amount: amount, intervalSeconds: intervalSeconds, memo: memo, active: true});
        emit PlanCreated(planId, msg.sender, amount, intervalSeconds);
    }

    /// @notice Deactivate a plan: no new subscriptions and no further collects.
    ///         Merchant-only. Existing subscription invoices/receipts are unaffected.
    function deactivatePlan(uint256 planId) external {
        Plan storage plan = _plan(planId);
        if (plan.merchant != msg.sender) revert NotPlanMerchant(msg.sender, planId);
        plan.active = false;
        emit PlanDeactivated(planId);
    }

    /// @notice Subscribe to a plan, paying from your tUSD8 allowance to AevumPayV4.
    /// @dev Requires an allowance of at least one period up front (fail fast).
    ///      The first period is due immediately. `maxPeriods` 0 = until cancelled.
    function subscribe(uint256 planId, uint32 maxPeriods) external returns (uint256 subId) {
        Plan storage plan = _plan(planId);
        if (!plan.active) revert PlanInactive(planId);
        if (token.allowance(msg.sender, address(pay)) < plan.amount) {
            revert InsufficientAllowance(msg.sender, plan.amount);
        }
        subId = _subscribe(planId, msg.sender, address(0), maxPeriods);
    }

    /// @notice Subscribe an agent to a plan. Agent-only; collects debit the agent
    ///         chain gross and obey allowlist + auto-approve rails at collect time.
    function subscribeAsAgent(uint256 planId, address agentAddress, uint32 maxPeriods)
        external
        returns (uint256 subId)
    {
        if (msg.sender != agentAddress) revert NotSubscriber(msg.sender, planId);
        Plan storage plan = _plan(planId);
        if (!plan.active) revert PlanInactive(planId);
        AevumPayV4.Agent memory agent = pay.agentOf(agentAddress);
        if (agent.owner == address(0) || !pay.isAgentActive(agentAddress)) {
            revert NotSubscriber(msg.sender, planId);
        }
        if (agent.allowlistOnly && !pay.isPayeeAllowed(agentAddress, plan.merchant)) {
            revert NotSubscriber(msg.sender, planId);
        }
        subId = _subscribe(planId, agent.owner, agentAddress, maxPeriods);
    }

    /// @notice Collect one due period: creates a fresh invoice for the plan amount
    ///         on AevumPayV4 and pays it in the same transaction. Anyone may call
    ///         (keeper). Atomic: a failed payment creates no invoice.
    function collectSubscription(uint256 subId) external nonReentrant returns (bytes32 invoiceId) {
        Subscription storage sub = _subscription(subId);
        if (!sub.active) revert SubscriptionInactive(subId);
        Plan storage plan = _plan(sub.planId);
        if (!plan.active) revert PlanInactive(sub.planId);
        if (sub.maxPeriods != 0 && sub.periodsPaid >= sub.maxPeriods) revert SubscriptionComplete(subId);
        // forge-lint: disable-next-line(block-timestamp) -- billing schedules are inherently timestamp-based.
        if (block.timestamp < sub.nextDueAt) revert SubscriptionNotDue(subId, sub.nextDueAt);
        if (sub.agent == address(0) && token.allowance(sub.subscriber, address(pay)) < plan.amount) {
            revert InsufficientAllowance(sub.subscriber, plan.amount);
        }

        // Effects first: advance the schedule and count the period before settling.
        sub.periodsPaid++;
        uint64 scheduled = sub.nextDueAt + plan.intervalSeconds;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64.
        uint64 now64 = uint64(block.timestamp);
        sub.nextDueAt = scheduled > now64 ? scheduled : now64 + plan.intervalSeconds;
        if (sub.maxPeriods != 0 && sub.periodsPaid >= sub.maxPeriods) sub.active = false;

        invoiceId = pay.createInvoiceFor(plan.merchant, plan.amount, plan.memo);
        if (sub.agent != address(0)) {
            pay.collectInvoicePaymentAsAgent(invoiceId, sub.agent);
        } else {
            pay.collectInvoicePayment(invoiceId, sub.subscriber);
        }
        emit SubscriptionCollected(subId, invoiceId, sub.periodsPaid, plan.amount);
    }

    /// @notice Cancel a subscription. Subscriber, its agent, or the plan merchant.
    function cancelSubscription(uint256 subId) external {
        Subscription storage sub = _subscription(subId);
        Plan storage plan = _plan(sub.planId);
        if (msg.sender != sub.subscriber && msg.sender != sub.agent && msg.sender != plan.merchant) {
            revert NotSubscriber(msg.sender, subId);
        }
        if (!sub.active) revert SubscriptionInactive(subId);
        sub.active = false;
        emit SubscriptionCancelled(subId);
    }

    /// @notice Read a plan.
    function planOf(uint256 planId) external view returns (Plan memory) {
        return _plans[planId];
    }

    /// @notice Read a subscription.
    function subscriptionOf(uint256 subId) external view returns (Subscription memory) {
        return _subscriptions[subId];
    }

    function _subscribe(uint256 planId, address subscriber, address agentAddress, uint32 maxPeriods)
        private
        returns (uint256 subId)
    {
        subId = ++_subNonce;
        _subscriptions[subId] = Subscription({
            planId: planId,
            subscriber: subscriber,
            agent: agentAddress,
            periodsPaid: 0,
            maxPeriods: maxPeriods,
            // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64.
            nextDueAt: uint64(block.timestamp),
            active: true
        });
        emit Subscribed(subId, planId, subscriber, agentAddress);
    }

    function _plan(uint256 planId) private view returns (Plan storage plan) {
        plan = _plans[planId];
        if (plan.merchant == address(0)) revert PlanNotFound(planId);
    }

    function _subscription(uint256 subId) private view returns (Subscription storage sub) {
        sub = _subscriptions[subId];
        if (sub.subscriber == address(0)) revert SubscriptionNotFound(subId);
    }
}
