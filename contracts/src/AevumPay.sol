// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title AevumPay
/// @author ModtDoctor Team
/// @notice Stablecoin (tUSD8) invoice payments for humans and AI agents on Aevum testnet.
/// @dev Built on the pattern of the QDay starter kit `Checkout.sol` (MIT) — the invoice
///      logic, agent registry and spending limits are written from scratch here.
///
///      HOW IT WORKS
///      - Human: creates an invoice (amount in tUSD8, memo, due date) and shares the link.
///        Any buyer pays the EXACT amount, either with `pay` (approve + call, buyer pays
///        gas) or `payWithAuthorization` (buyer signs EIP-3009 off-chain, anyone submits).
///        The money goes straight to the invoice creator; this contract never holds
///        anyone's funds except during the atomic transfer.
///      - AI agent: an owner registers an agent (`registerAgent`) with a `spendLimit` and
///        an `expiry`. The agent pays invoices on the owner's behalf, but can never spend
///        more than its limit, and the owner can revoke it at any time (`revokeAgent`).
///        Two agent payment paths:
///          1. `payAsAgent` — the agent itself calls; the contract pulls tUSD8 from the
///             owner via `transferFrom(owner, merchant, amount)` using the owner's ERC-20
///             approval to this contract (capped at the spend limit). The agent key is
///             the agent's own key, never the owner's.
///          2. `payAsAgentWithAuthorization` — gasless: the owner signs an EIP-3009
///             `ReceiveWithAuthorization` off-chain and a relayer submits it. Same
///             on-chain limit / expiry / revoke checks apply.
///        The official ERC-8004 agent registry is still in internal testing and is NOT
///        open for this challenge, so the registry lives in this contract (same shape:
///        name, agent address, owner) and can migrate to the official registry later.
///
///      SAFETY INVARIANTS
///      - An invoice can be paid exactly once, for exactly its stored amount.
///      - An EIP-3009 signature is bound to one invoice via
///        `authorizationNonce(invoiceId) = keccak256(address(this), invoiceId)`.
///      - Agent payments check revoke + expiry + spend limit BEFORE any token movement.
///      - No owner backdoor over anyone's funds: the contract holds no balances.
contract AevumPay is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    /// @notice Stored invoice status. `Expired` is never stored — see `statusOf`.
    enum Status {
        Open,
        Paid,
        Refunded,
        Cancelled,
        Expired
    }

    struct Invoice {
        address creator;
        address payer;
        uint256 amount;
        uint64 dueAt; // 0 = no expiry
        uint64 paidAt;
        Status status;
        string memo;
    }

    struct Agent {
        address owner;
        address agentAddress;
        string name;
        uint256 spendLimit;
        uint256 spent;
        uint64 expiry;
        bool revoked;
    }

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    /// @notice The stablecoin accepted for every payment (tUSD8 on Aevum testnet).
    IERC20 public immutable token;

    mapping(bytes32 invoiceId => Invoice) private _invoices;
    mapping(address creator => uint256 nonce) private _invoiceNonce;
    mapping(address agent => Agent) private _agents;
    /// @dev Name uniqueness is enforced per active agent; freed on revoke.
    mapping(bytes32 nameHash => address agent) private _nameToAgent;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event InvoiceCreated(
        bytes32 indexed invoiceId, address indexed creator, uint256 amount, uint64 dueAt, string memo
    );
    event Paid(bytes32 indexed invoiceId, address indexed payer, uint256 amount);
    event Refunded(bytes32 indexed invoiceId, address indexed payer, uint256 amount);
    event InvoiceCancelled(bytes32 indexed invoiceId);
    event AgentRegistered(
        address indexed owner, address indexed agent, string name, uint256 spendLimit, uint64 expiry
    );
    event AgentRevoked(address indexed owner, address indexed agent);
    event AgentPayment(
        bytes32 indexed invoiceId, address indexed agent, address indexed owner, uint256 amount
    );

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error ZeroAmount();
    error InvalidDueDate();
    error InvoiceNotFound();
    error AmountMismatch(bytes32 invoiceId, uint256 expected, uint256 provided);
    error InvoiceNotOpen(bytes32 invoiceId);
    error InvoiceExpired(bytes32 invoiceId);
    error AlreadyPaid(bytes32 invoiceId);
    error NotCreator(address caller);
    error NotPaid(bytes32 invoiceId);
    error EmptyName();
    error NameTaken(string name);
    error AgentAlreadyRegistered(address agent);
    error AgentNotFound(address agent);
    error AgentIsRevoked(address agent);
    error AgentExpired(address agent);
    error NotAgentOwner(address caller, address agent);
    error SpendLimitExceeded(address agent, uint256 spent, uint256 spendLimit, uint256 amount);
    error InvalidExpiry();
    error InvalidSpendLimit();

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // -------------------------------------------------------------------------
    // Invoices — human flow
    // -------------------------------------------------------------------------

    /// @notice Create an invoice for `amount` tUSD8 (6 decimals on tUSD8).
    /// @param dueAt Unix timestamp after which the invoice can no longer be paid.
    ///        Use 0 for "no expiry".
    /// @return invoiceId `keccak256(creator, nonce)` — unpredictable, unique per creator.
    function createInvoice(uint256 amount, string calldata memo, uint64 dueAt)
        external
        returns (bytes32 invoiceId)
    {
        if (amount == 0) revert ZeroAmount();
        // forge-lint: disable-next-line(block-timestamp) -- due dates are inherently timestamp-based.
        if (dueAt != 0 && dueAt <= block.timestamp) revert InvalidDueDate();

        uint256 nonce = _invoiceNonce[msg.sender]++;
        invoiceId = keccak256(abi.encodePacked(msg.sender, nonce));
        _invoices[invoiceId] = Invoice({
            creator: msg.sender,
            payer: address(0),
            amount: amount,
            dueAt: dueAt,
            paidAt: 0,
            status: Status.Open,
            memo: memo
        });
        emit InvoiceCreated(invoiceId, msg.sender, amount, dueAt, memo);
    }

    /// @notice Pay `invoiceId` with tUSD8 you have approved to this contract.
    /// @dev Reverts unless `amount` is exactly the invoice amount.
    function pay(bytes32 invoiceId, uint256 amount) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        _checkPayable(invoiceId, invoice);
        if (amount != invoice.amount) {
            revert AmountMismatch(invoiceId, invoice.amount, amount);
        }
        _recordPaid(invoiceId, invoice, msg.sender);
        token.safeTransferFrom(msg.sender, invoice.creator, amount);
    }

    /// @notice Pay `invoiceId` with an EIP-3009 `ReceiveWithAuthorization` signed by `from`.
    /// @dev The signed nonce must be `authorizationNonce(invoiceId)`; that ties the
    ///      signature to this invoice, so a relayer can't reuse it for another invoice.
    ///      `to` in the signed message must be this contract. The buyer needs no gas.
    function payWithAuthorization(
        bytes32 invoiceId,
        address from,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        _checkPayable(invoiceId, invoice);
        uint256 amount = invoice.amount;
        _recordPaid(invoiceId, invoice, from);
        _receiveWithAuthorization(invoiceId, from, amount, validAfter, validBefore, v, r, s);
        token.safeTransfer(invoice.creator, amount);
    }

    /// @notice Refund a paid invoice: tUSD8 goes back from the creator to the payer.
    /// @dev Only the creator, only once, only while Paid. The creator must have approved
    ///      this contract for `amount` first (the contract never escrows funds).
    function refund(bytes32 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.creator != msg.sender) revert NotCreator(msg.sender);
        if (invoice.status != Status.Paid) revert NotPaid(invoiceId);
        address payer = invoice.payer;
        uint256 amount = invoice.amount;
        invoice.status = Status.Refunded;
        emit Refunded(invoiceId, payer, amount);
        token.safeTransferFrom(msg.sender, payer, amount);
    }

    /// @notice Cancel an open invoice. Only the creator, only before it is paid.
    function cancelInvoice(bytes32 invoiceId) external {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.creator != msg.sender) revert NotCreator(msg.sender);
        if (invoice.status != Status.Open) revert InvoiceNotOpen(invoiceId);
        if (_isExpired(invoice)) revert InvoiceExpired(invoiceId);
        invoice.status = Status.Cancelled;
        emit InvoiceCancelled(invoiceId);
    }

    // -------------------------------------------------------------------------
    // Agent registry (on-contract; ERC-8004-style shape, see contract docs)
    // -------------------------------------------------------------------------

    /// @notice Register an agent under your ownership, with a spending limit and expiry.
    /// @dev Names must be unique among active agents. Re-registering a revoked agent
    ///      is allowed and resets its `spent` to zero.
    function registerAgent(string calldata name, address agentAddress, uint256 spendLimit, uint64 expiry)
        external
    {
        if (bytes(name).length == 0) revert EmptyName();
        if (agentAddress == address(0)) revert ZeroAddress();
        if (spendLimit == 0) revert InvalidSpendLimit();
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (expiry <= block.timestamp) revert InvalidExpiry();

        Agent storage existing = _agents[agentAddress];
        if (existing.owner != address(0) && !existing.revoked) {
            revert AgentAlreadyRegistered(agentAddress);
        }
        bytes32 nameHash = keccak256(bytes(name));
        address nameOwner = _nameToAgent[nameHash];
        if (nameOwner != address(0) && nameOwner != agentAddress) {
            revert NameTaken(name);
        }
        // A revoked agent's name was freed on revoke; re-registering the same
        // agent under the same name is fine.

        _agents[agentAddress] = Agent({
            owner: msg.sender,
            agentAddress: agentAddress,
            name: name,
            spendLimit: spendLimit,
            spent: 0,
            expiry: expiry,
            revoked: false
        });
        _nameToAgent[nameHash] = agentAddress;
        emit AgentRegistered(msg.sender, agentAddress, name, spendLimit, expiry);
    }

    /// @notice Revoke an agent. Takes effect immediately for all later payments.
    /// @dev The owner can also set their ERC-20 allowance to this contract to 0 as a
    ///      second layer, but `revokeAgent` alone already blocks every agent payment.
    function revokeAgent(address agentAddress) external {
        Agent storage agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        if (agent.owner != msg.sender) revert NotAgentOwner(msg.sender, agentAddress);
        if (agent.revoked) revert AgentIsRevoked(agentAddress);
        agent.revoked = true;
        delete _nameToAgent[keccak256(bytes(agent.name))];
        emit AgentRevoked(msg.sender, agentAddress);
    }

    // -------------------------------------------------------------------------
    // Agent payments
    // -------------------------------------------------------------------------

    /// @notice Pay `invoiceId` as a registered agent, pulling tUSD8 from the owner.
    /// @dev Only the agent address itself may call this (the agent key, never the
    ///      owner's). The owner must have approved this contract for at least the
    ///      invoice amount; the approval is capped by the agent's on-chain spend limit.
    ///      Revoke / expiry / limit are all checked BEFORE any token movement.
    function payAsAgent(bytes32 invoiceId, address agentAddress) external nonReentrant {
        if (msg.sender != agentAddress) revert NotAgentOwner(msg.sender, agentAddress);
        Invoice storage invoice = _invoice(invoiceId);
        Agent storage agent = _checkAgentPayable(invoiceId, invoice, agentAddress);
        uint256 amount = invoice.amount;
        _recordAgentPaid(invoiceId, invoice, agent, amount);
        // `from` is the registered agent's owner, bounded by the on-chain spend limit + revoke/expiry checks.
        // forge-lint: disable-next-line(arbitrary-send-erc20)
        token.safeTransferFrom(agent.owner, invoice.creator, amount);
    }

    /// @notice Gasless agent payment: the owner signs EIP-3009 off-chain and anyone
    ///         (e.g. a relayer) submits it. Same on-chain checks as `payAsAgent`.
    /// @dev `from` must be the agent's registered owner; the signed nonce must be
    ///      `authorizationNonce(invoiceId)`.
    function payAsAgentWithAuthorization(
        bytes32 invoiceId,
        address agentAddress,
        address from,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        Agent storage agent = _checkAgentPayable(invoiceId, invoice, agentAddress);
        if (agent.owner != from) revert NotAgentOwner(from, agentAddress);
        uint256 amount = invoice.amount;
        _recordAgentPaid(invoiceId, invoice, agent, amount);
        _receiveWithAuthorization(invoiceId, from, amount, validAfter, validBefore, v, r, s);
        token.safeTransfer(invoice.creator, amount);
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    /// @notice The EIP-3009 nonce a payer must sign to pay `invoiceId` through this contract.
    function authorizationNonce(bytes32 invoiceId) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), invoiceId));
    }

    /// @notice Current status of an invoice. Open invoices past `dueAt` read as Expired.
    function statusOf(bytes32 invoiceId) external view returns (Status) {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.status == Status.Open && _isExpired(invoice)) return Status.Expired;
        return invoice.status;
    }

    function invoiceOf(bytes32 invoiceId) external view returns (Invoice memory) {
        return _invoices[invoiceId];
    }

    function agentOf(address agentAddress) external view returns (Agent memory) {
        return _agents[agentAddress];
    }

    /// @notice Amount an agent has spent so far against its limit.
    function spentOf(address agentAddress) external view returns (uint256) {
        return _agents[agentAddress].spent;
    }

    /// @notice True when the agent is registered, not revoked, and not expired.
    function isAgentActive(address agentAddress) external view returns (bool) {
        Agent storage agent = _agents[agentAddress];
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        return agent.owner != address(0) && !agent.revoked && block.timestamp <= agent.expiry;
    }

    /// @notice Remaining spendable amount for an agent (0 when inactive).
    function remainingSpend(address agentAddress) external view returns (uint256) {
        Agent storage agent = _agents[agentAddress];
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (agent.owner == address(0) || agent.revoked || block.timestamp > agent.expiry) return 0;
        return agent.spendLimit - agent.spent;
    }

    function isPaid(bytes32 invoiceId) external view returns (bool) {
        return _invoices[invoiceId].status == Status.Paid;
    }

    // -------------------------------------------------------------------------
    // Internal
    // -------------------------------------------------------------------------

    function _invoice(bytes32 invoiceId) private view returns (Invoice storage invoice) {
        invoice = _invoices[invoiceId];
        if (invoice.creator == address(0)) revert InvoiceNotFound();
    }

    function _isExpired(Invoice storage invoice) private view returns (bool) {
        // forge-lint: disable-next-line(block-timestamp) -- due dates are inherently timestamp-based.
        return invoice.dueAt != 0 && block.timestamp > invoice.dueAt;
    }

    /// @dev Single EIP-3009 call site (kept separate to avoid stack-too-deep in callers).
    function _receiveWithAuthorization(
        bytes32 invoiceId,
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) private {
        // Effects (Paid + spent) are recorded before this call, and every caller is nonReentrant.
        // forgefmt: disable-start
        // forge-lint: disable-next-line(reentrancy-no-eth)
        IERC3009(address(token)).receiveWithAuthorization(from, address(this), amount, validAfter, validBefore, authorizationNonce(invoiceId), v, r, s);
        // forgefmt: disable-end
    }

    /// @dev Shared "can this invoice be paid now" gate for human payments.
    function _checkPayable(bytes32 invoiceId, Invoice storage invoice) private view {
        if (invoice.status == Status.Paid) revert AlreadyPaid(invoiceId);
        if (invoice.status != Status.Open) revert InvoiceNotOpen(invoiceId);
        if (_isExpired(invoice)) revert InvoiceExpired(invoiceId);
    }

    function _recordPaid(bytes32 invoiceId, Invoice storage invoice, address payer) private {
        invoice.status = Status.Paid;
        invoice.payer = payer;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.paidAt = uint64(block.timestamp);
        emit Paid(invoiceId, payer, invoice.amount);
    }

    /// @dev Agent gate: invoice payable AND agent registered, not revoked, not expired,
    ///      and with enough remaining limit. All checks run before any token movement.
    function _checkAgentPayable(bytes32 invoiceId, Invoice storage invoice, address agentAddress)
        private
        view
        returns (Agent storage agent)
    {
        _checkPayable(invoiceId, invoice);
        agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        if (agent.revoked) revert AgentIsRevoked(agentAddress);
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (block.timestamp > agent.expiry) revert AgentExpired(agentAddress);
        if (agent.spent + invoice.amount > agent.spendLimit) {
            revert SpendLimitExceeded(agentAddress, agent.spent, agent.spendLimit, invoice.amount);
        }
    }

    /// @dev Effects for an agent payment: mark the invoice Paid and accumulate `spent`
    ///      before the token transfer (checks-effects-interactions).
    function _recordAgentPaid(bytes32 invoiceId, Invoice storage invoice, Agent storage agent, uint256 amount)
        private
    {
        invoice.status = Status.Paid;
        invoice.payer = agent.owner;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.paidAt = uint64(block.timestamp);
        agent.spent += amount;
        emit Paid(invoiceId, agent.owner, amount);
        emit AgentPayment(invoiceId, agent.agentAddress, agent.owner, amount);
    }
}
