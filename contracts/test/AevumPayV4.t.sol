// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayV4} from "../src/AevumPayV4.sol";
import {AevumSubscriptions} from "../src/AevumSubscriptions.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice V4 additions: human approval queue, CoP skeleton + name-change timelock,
///         subscriptions, ERC-8004 identity linkage. Attack cases are marked
///         `test_attack_*` and mirror the live campaign in ONCHAIN-EVIDENCE §I.
contract AevumPayV4Test is Test {
    MockUSD8 token;
    AevumPayV4 pay;
    AevumSubscriptions subs;

    address merchant = makeAddr("merchant");
    address merchant2 = makeAddr("merchant2");
    address owner;
    uint256 ownerKey;
    address agent = makeAddr("agent");
    address sub = makeAddr("sub");
    address guardian = makeAddr("guardian");
    address stranger = makeAddr("stranger");
    address subscriber = makeAddr("subscriber");
    address keeper = makeAddr("keeper");

    uint256 constant PRICE = 5e6;
    uint256 constant LIMIT = 100e6;
    uint256 constant FUND = 1_000e6;
    uint256 constant AUTO = 2e6; // auto-approve limit

    function setUp() public {
        (owner, ownerKey) = makeAddrAndKey("owner");
        token = new MockUSD8();
        pay = new AevumPayV4(IERC20(address(token)));
        subs = new AevumSubscriptions(pay);
        pay.setSubscriptionsContract(address(subs));
        token.mint(owner, FUND);
        token.mint(subscriber, FUND);
        token.mint(merchant, FUND);
    }

    // ---------- helpers ----------

    function _invoice(address creator, uint256 amount) internal returns (bytes32 id) {
        vm.prank(creator);
        id = pay.createInvoice(amount, "v4 invoice", 0);
    }

    function _registerAgent(uint256 autoLimit) internal {
        vm.prank(owner);
        pay.registerAgent("helper-v4", agent, LIMIT, uint64(block.timestamp + 30 days));
        vm.prank(owner);
        token.approve(address(pay), type(uint256).max);
        if (autoLimit != 0) {
            vm.prank(owner);
            pay.setAgentAutoApproveLimit(agent, autoLimit);
        }
    }

    function _request(bytes32 id) internal returns (uint256 requestId) {
        vm.prank(agent);
        requestId = pay.requestAgentPayment(id, agent);
    }

    // ---------- approval queue: happy paths ----------

    function test_approval_underLimitAutoExecutes() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, 1e6); // below AUTO
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        assertTrue(pay.isPaid(id));
        assertEq(token.balanceOf(merchant), FUND + 1e6);
    }

    function test_approval_overLimitQueuesThenApproves() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE); // above AUTO
        uint256 requestId = _request(id);
        assertEq(uint256(pay.approvalRequestOf(requestId).status), uint256(AevumPayV4.ApprovalStatus.Pending));
        assertFalse(pay.isPaid(id));

        vm.prank(owner);
        pay.approveAgentPayment(requestId);
        assertTrue(pay.isPaid(id));
        assertEq(token.balanceOf(merchant), FUND + PRICE);
        assertEq(pay.spentOf(agent), PRICE);
        assertEq(uint256(pay.approvalRequestOf(requestId).status), uint256(AevumPayV4.ApprovalStatus.Approved));
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function test_approval_rejectKeepsInvoiceOpen() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.prank(owner);
        pay.rejectAgentPayment(requestId);
        assertFalse(pay.isPaid(id));
        assertEq(uint256(pay.statusOf(id)), uint256(AevumPayV4.Status.Open));
        assertEq(pay.spentOf(agent), 0);
        // Human can still pay it normally.
        vm.startPrank(subscriber);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        assertTrue(pay.isPaid(id));
    }

    function test_approval_cancelByAgent() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.prank(agent);
        pay.cancelAgentPaymentRequest(requestId);
        assertEq(uint256(pay.approvalRequestOf(requestId).status), uint256(AevumPayV4.ApprovalStatus.Cancelled));
        // Agent may re-request after cancelling.
        uint256 requestId2 = _request(id);
        assertTrue(requestId2 != requestId);
    }

    function test_approval_expiredRequestCanBeReplaced() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.warp(block.timestamp + 25 hours);
        uint256 requestId2 = _request(id);
        assertTrue(requestId2 != requestId);
        vm.prank(owner);
        pay.approveAgentPayment(requestId2);
        assertTrue(pay.isPaid(id));
    }

    function test_approval_queueDisabledByDefault() public {
        _registerAgent(0);
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        pay.payAsAgent(id, agent); // v3 semantics: executes directly
        assertTrue(pay.isPaid(id));
    }

    // ---------- approval queue: attacks ----------

    function test_attack_directPayAboveAutoLimitReverts() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.ApprovalRequired.selector, id, PRICE, AUTO));
        pay.payAsAgent(id, agent);
    }

    function test_attack_batchAboveAutoLimitReverts() public {
        _registerAgent(AUTO);
        bytes32 small = _invoice(merchant, 1e6);
        bytes32 big = _invoice(merchant, PRICE);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = small;
        ids[1] = big;
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.ApprovalRequired.selector, big, PRICE, AUTO));
        pay.payBatchAsAgent(ids, agent);
        assertFalse(pay.isPaid(small)); // atomic: nothing paid
    }

    function test_attack_strangerCannotApprove() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.NotRequestOwner.selector, stranger, requestId));
        pay.approveAgentPayment(requestId);
    }

    function test_attack_guardianCannotApprove() public {
        _registerAgent(AUTO);
        vm.prank(owner);
        pay.setAgentGuardian(agent, guardian);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.NotRequestOwner.selector, guardian, requestId));
        pay.approveAgentPayment(requestId);
        // But the guardian kill-switch still works, and then approval is impossible.
        vm.prank(guardian);
        pay.revokeAgent(agent);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.AgentIsRevoked.selector, agent));
        pay.approveAgentPayment(requestId);
    }

    function test_attack_doubleApproveReverts() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.prank(owner);
        pay.approveAgentPayment(requestId);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.ApprovalNotPending.selector, requestId));
        pay.approveAgentPayment(requestId);
        assertEq(pay.spentOf(agent), PRICE); // charged once
    }

    function test_attack_approveAfterInvoicePaidElsewhereReverts() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.startPrank(subscriber);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.AlreadyPaid.selector, id));
        pay.approveAgentPayment(requestId);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_attack_approveExpiredReverts() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.warp(block.timestamp + 24 hours + 1);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.ApprovalExpired.selector, requestId));
        pay.approveAgentPayment(requestId);
    }

    function test_attack_duplicatePendingRequestReverts() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        _request(id);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.ApprovalAlreadyPending.selector, id, agent));
        pay.requestAgentPayment(id, agent);
    }

    function test_attack_requestByNonAgentReverts() public {
        _registerAgent(AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.NotAgentOwner.selector, stranger, agent));
        pay.requestAgentPayment(id, agent);
    }

    function test_attack_approveOverChainLimitReverts() public {
        _registerAgent(AUTO);
        // Drain most of the limit with approved payments, then queue one that no
        // longer fits: approval must re-check the chain spend.
        bytes32 id1 = _invoice(merchant, 60e6);
        uint256 r1 = _request(id1);
        vm.prank(owner);
        pay.approveAgentPayment(r1);
        bytes32 id2 = _invoice(merchant, 50e6); // 60 + 50 > LIMIT 100
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPayV4.SpendLimitExceeded.selector, agent, 60e6, LIMIT, 50e6)
        );
        pay.requestAgentPayment(id2, agent);
    }

    function test_attack_approveAfterAllowlistRemovedReverts() public {
        _registerAgent(AUTO);
        vm.prank(owner);
        pay.setAgentAllowlistOnly(agent, true);
        vm.prank(owner);
        pay.setAgentPayee(agent, merchant, true);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 requestId = _request(id);
        vm.prank(owner);
        pay.setAgentPayee(agent, merchant, false);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.PayeeNotAllowlisted.selector, agent, merchant));
        pay.approveAgentPayment(requestId);
    }

    function test_attack_setAutoLimitByStrangerReverts() public {
        _registerAgent(0);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.NotAgentOwner.selector, stranger, agent));
        pay.setAgentAutoApproveLimit(agent, 1e6);
    }

    function test_attack_approveNonexistentReverts() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.ApprovalNotFound.selector, 999));
        pay.approveAgentPayment(999);
    }

    function test_approval_subAgentRequestOwnerApproves() public {
        _registerAgent(0);
        vm.prank(owner);
        pay.registerSubAgent(agent, "sub-v4", sub, 50e6, uint64(block.timestamp + 30 days));
        vm.prank(owner);
        pay.setAgentAutoApproveLimit(sub, AUTO);
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(sub);
        uint256 requestId = pay.requestAgentPayment(id, sub);
        vm.prank(owner);
        pay.approveAgentPayment(requestId);
        assertTrue(pay.isPaid(id));
        assertEq(pay.spentOf(sub), PRICE);
        assertEq(pay.spentOf(agent), PRICE); // chain debit
    }

    // ---------- CoP: skeleton + timelock ----------

    function test_cop_skeletonNormalization() public {
        vm.prank(merchant);
        pay.registerName("Acme-Cloud");
        // Every confusable variant resolves to the same skeleton owner.
        assertEq(pay.merchantOfSkeleton("acme_cl0ud"), merchant);
        assertEq(pay.merchantOfSkeleton("ACME CLOUD"), merchant);
        assertEq(pay.merchantOfSkeleton("acmecloud"), merchant);
        assertEq(pay.merchantOfSkeleton("acme-clouds"), address(0));
        vm.prank(merchant2);
        pay.registerName("$ecurePay");
        assertEq(pay.merchantOfSkeleton("securepay"), merchant2);
        assertEq(pay.merchantOfSkeleton("H3llo"), address(0));
    }

    function test_cop_registerAndResolve() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        assertEq(pay.nameOf(merchant), "acme-cloud");
        assertEq(pay.merchantOfName("acme-cloud"), merchant);
        assertEq(pay.merchantOfSkeleton("ACME_CLOUD"), merchant);
    }

    function test_attack_lookalikeSkeletonReverts() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(stranger);
        vm.expectRevert(AevumPayV4.NameSkeletonTaken.selector);
        pay.registerName("acme-cl0ud");
        vm.prank(stranger);
        vm.expectRevert(AevumPayV4.NameSkeletonTaken.selector);
        pay.registerName("ACME CLOUD");
        vm.prank(stranger);
        vm.expectRevert(AevumPayV4.MerchantNameTaken.selector);
        pay.registerName("acme-cloud");
    }

    function test_attack_invalidNameCharactersRevert() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPayV4.InvalidNameCharacter.selector);
        pay.registerName("acme!");
        vm.prank(merchant);
        vm.expectRevert(AevumPayV4.InvalidNameCharacter.selector);
        pay.registerName("---"); // empty skeleton
        vm.prank(merchant);
        vm.expectRevert(AevumPayV4.InvalidNameCharacter.selector);
        pay.registerName(unicode"acmé"); // non-ASCII homoglyph smuggling
    }

    function test_cop_nameChangeTimelocked() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(merchant);
        pay.registerName("acme-payments"); // starts timelock, old name still live
        assertEq(pay.nameOf(merchant), "acme-cloud");
        (string memory pending, uint64 executeAfter) = pay.pendingNameChangeOf(merchant);
        assertEq(pending, "acme-payments");
        assertEq(executeAfter, uint64(block.timestamp) + 24 hours);

        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.NameChangeNotReady.selector, executeAfter));
        pay.executeNameChange();

        vm.warp(block.timestamp + 24 hours);
        vm.prank(merchant);
        pay.executeNameChange();
        assertEq(pay.nameOf(merchant), "acme-payments");
        assertEq(pay.merchantOfName("acme-cloud"), address(0));
        assertEq(pay.merchantOfSkeleton("acmecloud"), address(0));
        assertEq(pay.merchantOfSkeleton("acmepayments"), merchant);
    }

    function test_attack_nameChangeToTakenSkeletonReverts() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(merchant2);
        pay.registerName("globex");
        vm.prank(merchant2);
        vm.expectRevert(AevumPayV4.NameSkeletonTaken.selector);
        pay.registerName("acme_cl0ud");
    }

    function test_attack_skeletonGrabbedDuringTimelockBlocksExecution() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(merchant);
        pay.registerName("new-brand");
        // Stranger registers a lookalike of the pending name before execution.
        vm.prank(stranger);
        pay.registerName("new_brand");
        vm.warp(block.timestamp + 24 hours);
        vm.prank(merchant);
        vm.expectRevert(AevumPayV4.NameSkeletonTaken.selector);
        pay.executeNameChange();
        assertEq(pay.nameOf(merchant), "acme-cloud"); // unchanged
    }

    function test_cop_reregisterReplacesPendingChange() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(merchant);
        pay.registerName("acme-payments");
        vm.prank(merchant);
        pay.registerName("acme-billing"); // replaces pending, restarts timelock
        (string memory pending, uint64 executeAfter) = pay.pendingNameChangeOf(merchant);
        assertEq(pending, "acme-billing");
        assertEq(executeAfter, uint64(block.timestamp) + 24 hours);
        assertEq(pay.nameOf(merchant), "acme-cloud");
    }

    function test_cop_executedChangeFreesOldSkeleton() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(merchant);
        pay.registerName("acme-payments");
        vm.warp(block.timestamp + 24 hours);
        vm.prank(merchant);
        pay.executeNameChange();
        // Old skeleton is free for another merchant after the change executes.
        vm.prank(merchant2);
        pay.registerName("acme_cloud");
        assertEq(pay.merchantOfName("acme_cloud"), merchant2);
    }

    function test_cop_sameSkeletonCaseChange() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(merchant);
        pay.registerName("Acme-Cloud"); // same skeleton, different exact string
        vm.warp(block.timestamp + 24 hours);
        vm.prank(merchant);
        pay.executeNameChange();
        assertEq(pay.nameOf(merchant), "Acme-Cloud");
        assertEq(pay.merchantOfSkeleton("acmecloud"), merchant);
    }

    function test_cop_sameNameReregisterIsNoop() public {
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        vm.prank(merchant);
        pay.registerName("acme-cloud");
        (, uint64 executeAfter) = pay.pendingNameChangeOf(merchant);
        assertEq(executeAfter, 0);
    }

    // ---------- subscriptions ----------

    function _plan(uint256 amount, uint64 interval) internal returns (uint256 planId) {
        vm.prank(merchant);
        planId = subs.createPlan(amount, interval, "hosting plan");
    }

    function test_subscribe_collectLifecycle() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        uint256 subId = subs.subscribe(planId, 3);
        vm.stopPrank();

        // Period 1 due immediately; anyone (keeper) can collect.
        vm.prank(keeper);
        bytes32 inv1 = subs.collectSubscription(subId);
        assertTrue(pay.isPaid(inv1));
        AevumPayV4.Invoice memory inv = pay.invoiceOf(inv1);
        assertEq(inv.creator, merchant);
        assertEq(inv.payer, subscriber);
        assertEq(inv.amount, 3e6);
        assertEq(token.balanceOf(merchant), FUND + 3e6);

        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(keeper);
        bytes32 inv2 = subs.collectSubscription(subId);
        assertTrue(pay.isPaid(inv2));
        assertTrue(inv2 != inv1);

        vm.warp(vm.getBlockTimestamp() + 1 days);
        subs.collectSubscription(subId);
        AevumSubscriptions.Subscription memory sub_ = subs.subscriptionOf(subId);
        assertEq(sub_.periodsPaid, 3);
        assertFalse(sub_.active); // maxPeriods reached
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function test_subscribe_missedPeriodsForgivenNotStacked() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        uint256 subId = subs.subscribe(planId, 0);
        vm.stopPrank();
        subs.collectSubscription(subId);
        vm.warp(block.timestamp + 10 days); // 9 periods missed
        subs.collectSubscription(subId); // collects ONE period, not ten
        assertEq(token.balanceOf(merchant), FUND + 6e6);
        AevumSubscriptions.Subscription memory sub_ = subs.subscriptionOf(subId);
        assertEq(sub_.periodsPaid, 2);
        assertTrue(sub_.nextDueAt > block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.SubscriptionNotDue.selector, subId, sub_.nextDueAt));
        subs.collectSubscription(subId);
    }

    function test_subscribe_cancelStopsCollects() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        uint256 subId = subs.subscribe(planId, 0);
        subs.cancelSubscription(subId);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.SubscriptionInactive.selector, subId));
        subs.collectSubscription(subId);
    }

    function test_subscribe_agentFunded() public {
        _registerAgent(0);
        uint256 planId = _plan(3e6, 1 days);
        vm.prank(agent);
        uint256 subId = subs.subscribeAsAgent(planId, agent, 2);
        vm.prank(keeper);
        bytes32 inv1 = subs.collectSubscription(subId);
        assertTrue(pay.isPaid(inv1));
        assertEq(pay.spentOf(agent), 3e6); // gross chain debit
        AevumPayV4.Invoice memory inv = pay.invoiceOf(inv1);
        assertEq(inv.payer, owner);
        vm.warp(block.timestamp + 1 days);
        subs.collectSubscription(subId);
        assertEq(pay.spentOf(agent), 6e6);
    }

    function test_subscribe_refundCollectedPeriod() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        uint256 subId = subs.subscribe(planId, 0);
        vm.stopPrank();
        bytes32 inv1 = subs.collectSubscription(subId);
        vm.startPrank(merchant);
        token.approve(address(pay), 3e6);
        pay.refund(inv1);
        vm.stopPrank();
        assertEq(uint256(pay.statusOf(inv1)), uint256(AevumPayV4.Status.Refunded));
        assertEq(token.balanceOf(subscriber), FUND);
    }

    function test_attack_subscribeWithoutAllowanceReverts() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.InsufficientAllowance.selector, stranger, 3e6));
        subs.subscribe(planId, 0);
    }

    function test_attack_doubleCollectSamePeriodReverts() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        uint256 subId = subs.subscribe(planId, 0);
        vm.stopPrank();
        subs.collectSubscription(subId);
        AevumSubscriptions.Subscription memory sub_ = subs.subscriptionOf(subId);
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.SubscriptionNotDue.selector, subId, sub_.nextDueAt));
        subs.collectSubscription(subId);
    }

    function test_attack_collectAfterAllowanceRevokedReverts() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), 3e6); // exactly one period
        uint256 subId = subs.subscribe(planId, 0);
        vm.stopPrank();
        subs.collectSubscription(subId);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.InsufficientAllowance.selector, subscriber, 3e6));
        subs.collectSubscription(subId);
    }

    function test_attack_agentSubscriptionOverAutoLimitCannotCollect() public {
        _registerAgent(AUTO); // AUTO = 2e6 < plan 3e6
        uint256 planId = _plan(3e6, 1 days);
        vm.prank(agent);
        uint256 subId = subs.subscribeAsAgent(planId, agent, 0);
        bytes32 expectedInvoice = keccak256(abi.encodePacked(merchant, uint256(0)));
        vm.expectRevert(
            abi.encodeWithSelector(AevumPayV4.ApprovalRequired.selector, expectedInvoice, 3e6, AUTO)
        );
        subs.collectSubscription(subId);
        // Owner raises the auto-approve limit: collect now succeeds.
        vm.prank(owner);
        pay.setAgentAutoApproveLimit(agent, 5e6);
        bytes32 inv1 = subs.collectSubscription(subId);
        assertTrue(pay.isPaid(inv1));
    }

    function test_attack_agentSubscriptionRevokedCannotCollect() public {
        _registerAgent(0);
        uint256 planId = _plan(3e6, 1 days);
        vm.prank(agent);
        uint256 subId = subs.subscribeAsAgent(planId, agent, 0);
        vm.prank(owner);
        pay.revokeAgent(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.AgentIsRevoked.selector, agent));
        subs.collectSubscription(subId);
    }

    function test_attack_deactivatedPlanCannotCollect() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        uint256 subId = subs.subscribe(planId, 0);
        vm.stopPrank();
        vm.prank(merchant);
        subs.deactivatePlan(planId);
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.PlanInactive.selector, planId));
        subs.collectSubscription(subId);
    }

    function test_attack_strangerCannotCancelSubscription() public {
        uint256 planId = _plan(3e6, 1 days);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        uint256 subId = subs.subscribe(planId, 0);
        vm.stopPrank();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.NotSubscriber.selector, stranger, subId));
        subs.cancelSubscription(subId);
    }

    function test_attack_invalidPlanParamsRevert() public {
        vm.prank(merchant);
        vm.expectRevert(AevumSubscriptions.ZeroAmount.selector);
        subs.createPlan(0, 1 days, "x");
        vm.prank(merchant);
        vm.expectRevert(AevumSubscriptions.InvalidInterval.selector);
        subs.createPlan(3e6, 59, "x");
        vm.prank(subscriber);
        vm.expectRevert(abi.encodeWithSelector(AevumSubscriptions.PlanNotFound.selector, 777));
        subs.subscribe(777, 0);
    }

    // ---------- identity linkage ----------

    function test_identity_setAndRead() public {
        _registerAgent(0);
        address registry = makeAddr("identityRegistry");
        vm.prank(owner);
        pay.setAgentIdentity(agent, registry, 42);
        (address reg, uint256 id) = pay.agentIdentityOf(agent);
        assertEq(reg, registry);
        assertEq(id, 42);
    }

    function test_attack_strangerCannotSetIdentity() public {
        _registerAgent(0);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV4.NotAgentOwner.selector, stranger, agent));
        pay.setAgentIdentity(agent, stranger, 1);
    }

    // ---------- v3 parity spot checks ----------

    function test_parity_nettingStillSettles() public {
        address a = makeAddr("a");
        address b = makeAddr("b");
        address c = makeAddr("c");
        uint256 ka = uint256(keccak256("a"));
        uint256 kb = uint256(keccak256("b"));
        uint256 kc = uint256(keccak256("c"));
        a = vm.addr(ka);
        b = vm.addr(kb);
        c = vm.addr(kc);
        token.mint(a, FUND);
        token.mint(b, FUND);
        token.mint(c, FUND);
        bytes32 i1 = _invoice(a, 1e6);
        bytes32 i2 = _invoice(b, 1e6);
        bytes32 i3 = _invoice(c, 1e6);
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = i1;
        ids[1] = i2;
        ids[2] = i3;
        address[] memory payers = new address[](3);
        payers[0] = b;
        payers[1] = c;
        payers[2] = a;
        // Perfect cycle: zero net debtors, zero consents, zero moved.
        pay.settleNet(ids, payers, new AevumPayV4.NetConsent[](0), new bytes[](0));
        assertTrue(pay.isPaid(i1) && pay.isPaid(i2) && pay.isPaid(i3));
        assertEq(token.balanceOf(a), FUND);
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function test_parity_batchCreateAndPay() public {
        uint256[] memory amounts = new uint256[](3);
        amounts[0] = 1e6;
        amounts[1] = 2e6;
        amounts[2] = 3e6;
        string[] memory memos = new string[](3);
        memos[0] = "x";
        memos[1] = "y";
        memos[2] = "z";
        vm.prank(merchant);
        bytes32[] memory ids = pay.createInvoicesBatch(amounts, memos, 0);
        vm.startPrank(subscriber);
        token.approve(address(pay), type(uint256).max);
        pay.payBatch(ids);
        vm.stopPrank();
        assertTrue(pay.isPaid(ids[0]) && pay.isPaid(ids[1]) && pay.isPaid(ids[2]));
        assertEq(token.balanceOf(merchant), FUND + 6e6);
    }

    function testFuzz_skeletonNeverAdmitsCollision(uint8 seed) public {
        vm.assume(seed < 26);
        string memory base = "acmecloud";
        vm.prank(merchant);
        pay.registerName(base);
        // Mutate one letter to a confusable digit where possible; skeleton must match.
        bytes memory mutated = bytes("acmecloud");
        uint256 pos = seed % mutated.length;
        bytes1 orig = mutated[pos];
        if (orig == bytes1("o")) mutated[pos] = bytes1("0");
        else if (orig == bytes1("l")) mutated[pos] = bytes1("1");
        else if (orig == bytes1("e")) mutated[pos] = bytes1("3");
        else return; // no confusable at this position
        vm.prank(stranger);
        vm.expectRevert(AevumPayV4.NameSkeletonTaken.selector);
        pay.registerName(string(mutated));
    }
}
