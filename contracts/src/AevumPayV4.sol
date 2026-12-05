// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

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

/// @title AevumPayV4
/// @author ModtDoctor Team
/// @notice Stablecoin (tUSD8) invoice payments for humans and AI agents on Aevum testnet,
///         extended with NON-CUSTODIAL multilateral invoice netting.
/// @dev V4 is a companion to the deployed `AevumPay` (v1), `AevumPayV2` and `AevumPayV3`,
///      all untouched. Every v3 function keeps its exact signature; v4 adds:
///      - Human approval queue (`setAgentAutoApproveLimit` + `requestAgentPayment` /
///        `approveAgentPayment`): an agent payment above its per-payment auto-approve
///        limit cannot execute directly — the agent queues it, and only the owner can
///        approve (executing with full rail re-checks) or reject it. Requests expire
///        after 24 hours. Guardians stay revoke-only and can never approve.
///      - Confirmation-of-payee hardening: merchant names are unique by confusable
///        SKELETON (case/separator/homoglyph-normalized), so a lookalike name such as
///        `acme-cl0ud` cannot register next to `acme-cloud`; and changing an existing
///        merchant name is timelocked 24 hours with a public pending-change record,
///        so a hijacked merchant key cannot silently redirect future payments.
///      - Subscriptions via the `AevumSubscriptions` companion (wired once by the
///        deployer): recurring tUSD8 payments where every period collects into a fresh
///        paid invoice with its own on-chain receipt, through this contract's gated
///        collect hooks. Missed periods are forgiven, never stacked. Agent-funded
///        subscriptions obey the same rails (gross chain debit, allowlist, auto-approve).
///      - ERC-8004 identity linkage (`setAgentIdentity`): an owner can bind an agent to
///        its ERC-8004 identity id in a registry contract, readable by payers.
///      V3 additions retained:
///      - Batch invoice creation (`createInvoicesBatch`): up to 128 invoices in one tx,
///        so epoch-scale netting runs do not need one transaction per invoice.
///      - Larger netting sets: `settleNet` accepts up to 128 invoices (v2: 32).
///      - Hierarchical sub-agent delegation (`registerSubAgent`): an active agent (or its
///        owner) can delegate a scoped sub-budget to a sub-agent. Sub-agent payments debit
///        EVERY ancestor's gross `spent`, so a sub-agent can never outspend its parent's
///        remaining budget, and revoking or expiring any ancestor instantly disables the
///        whole subtree. Depth is capped at 4.
///      - Guardian kill-switch (`setAgentGuardian`): the owner can appoint a guardian who
///        may revoke an agent instantly but can never spend, raise limits, or change
///        allowlists. A parent agent may also revoke its own sub-agents.
///      - Merchant names (confirmation of payee): a unique human-readable name per merchant
///        address, so a payer can verify who they are about to pay before signing.
///      - Agent payee allowlists: an owner can restrict an agent to an explicit set of
///        merchant addresses (`allowlistOnly`), enforced on every agent payment path.
///      - PQ attestation anchors: an invoice creator can anchor a post-quantum attestation
///        hash (e.g. an ML-DSA signature digest) to an invoice, exactly once.
///      - Batch payments: pay many invoices in one transaction (`payBatch`,
///        `payBatchAsAgent`), atomically.
///      - Multilateral netting (`settleNet`, `settleNetAsAgent`): a set of invoices with
///        designated payers settles atomically while ONLY net amounts move, directly from
///        net debtors to net creditors. The contract never takes custody: unlike a
///        custodial clearing house, no funds ever sit in this contract.
///
///      SAFETY INVARIANTS
///      - An invoice can be paid exactly once, for exactly its stored amount, on every
///        path (single, batch, agent, netting). All paths funnel through the same
///        payable gate and the same Paid transition.
///      - Netting moves only nets: for every party, balance delta == credits - debits
///        over the settled set; the nets sum to zero; `netMoved` is the sum of positive
///        nets and equals the total token amount transferred. A perfect cycle moves 0.
///      - The contract's token balance is 0 after every call. Netting transfers go
///        debtor -> creditor via `transferFrom`; the contract is never a holder.
///      - A netting consent binds the exact invoice set: `setHash` commits to the ordered
///        (invoiceIds, payers) pair, `maxDebit` caps the signer's net debit, and `expiry`
///        bounds validity. Consents are verified with EIP-712 + `SignatureChecker`
///        (EOA and ERC-1271 smart accounts). Settled invoices become Paid, so a consent
///        cannot be replayed.
///      - Agent accounting is GROSS, never net: `spent` increases by the full amount of
///        every agent-funded invoice, so cycles cannot launder spend-limit usage. The
///        limit is checked on the gross sum before any transfer.
///      - An EIP-3009 signature is bound to one invoice via
///        `authorizationNonce(invoiceId) = keccak256(address(this), invoiceId)`.
///      - Agent payments check revoke + expiry + allowlist + spend limit BEFORE any
///        token movement.
///      - No owner backdoor over anyone's funds: the contract holds no balances.
contract AevumPayV4 is ReentrancyGuard, EIP712 {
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
        /// @notice Post-quantum attestation hash anchored by the creator (0 = none).
        bytes32 pqAttestationHash;
    }

    struct Agent {
        address owner;
        address agentAddress;
        string name;
        uint256 spendLimit;
        uint256 spent;
        uint64 expiry;
        bool revoked;
        /// @notice When true, the agent may only pay allowlisted merchants.
        bool allowlistOnly;
        /// @notice Delegating parent agent (address(0) for a top-level agent). Sub-agent
        ///         payments debit every ancestor's `spent`; any revoked/expired ancestor
        ///         disables the whole subtree.
        address parent;
        /// @notice Kill-switch guardian appointed by the owner (address(0) = none). A
        ///         guardian may revoke this agent but can never spend or change limits.
        address guardian;
        /// @notice Delegation depth: 0 for top-level agents, parent.depth + 1 for subs.
        uint8 depth;
        /// @notice Per-payment auto-approve limit (v4). 0 = queue disabled (every payment
        ///         auto-executes). When > 0, an agent payment above this amount must go
        ///         through the human approval queue.
        uint256 autoApproveLimit;
    }

    /// @notice Lifecycle of a queued agent payment (v4 approval queue).
    enum ApprovalStatus {
        Pending,
        Approved,
        Rejected,
        Cancelled
    }

    /// @notice One queued agent payment awaiting the owner's decision (v4).
    struct ApprovalRequest {
        bytes32 invoiceId;
        address agent;
        address owner;
        uint64 expiresAt;
        ApprovalStatus status;
    }

    /// @notice A timelocked merchant-name change awaiting execution (v4 CoP).
    struct PendingNameChange {
        string newName;
        uint64 executeAfter;
    }

    /// @notice EIP-712 consent for one net debtor in a netting set.
    struct NetConsent {
        bytes32 setHash;
        uint256 maxDebit;
        uint256 expiry;
    }

    /// @dev Internal bundle for a computed netting plan (keeps stack frames small).
    struct NetPlan {
        address[] parties;
        int256[] nets;
        uint256 gross;
        uint256 netMoved;
        bytes32 setHash;
    }

    bytes32 public constant NET_CONSENT_TYPEHASH =
        keccak256("NetConsent(bytes32 setHash,uint256 maxDebit,uint256 expiry)");

    uint256 internal constant MAX_NET_SET = 128;
    uint256 internal constant MAX_PARTIES = 256; // 2 per invoice at most
    uint256 internal constant MAX_NAME_LENGTH = 32;
    uint256 internal constant MAX_BATCH_CREATE = 128;
    uint8 internal constant MAX_AGENT_DEPTH = 4;
    /// @dev v4: approval requests expire 24 hours after being queued.
    uint64 internal constant APPROVAL_TTL = 24 hours;
    /// @dev v4: merchant-name changes execute only 24 hours after being requested.
    uint64 internal constant NAME_CHANGE_TIMELOCK = 24 hours;

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    /// @notice The stablecoin accepted for every payment (tUSD8 on Aevum testnet).
    IERC20 public immutable token;

    mapping(bytes32 invoiceId => Invoice) private _invoices;
    mapping(address creator => uint256 nonce) private _invoiceNonce;
    mapping(address agent => Agent) private _agents;
    /// @dev Agent-name uniqueness is enforced per active agent; freed on revoke.
    mapping(bytes32 nameHash => address agent) private _nameToAgent;

    /// @dev Merchant names (confirmation of payee): one name per address, unique names.
    mapping(bytes32 nameHash => address merchant) private _merchantNameOwner;
    mapping(address merchant => string name) private _merchantNames;
    /// @dev v4 CoP: confusable-skeleton uniqueness — a lookalike of a registered name
    ///      cannot register, even with different case, separators or homoglyph digits.
    mapping(bytes32 skeletonHash => address merchant) private _skeletonOwner;
    /// @dev v4 CoP: timelocked name changes (merchant => pending change).
    mapping(address merchant => PendingNameChange pending) private _pendingNameChanges;

    /// @dev v4 approval queue.
    mapping(uint256 requestId => ApprovalRequest request) private _approvalRequests;
    mapping(bytes32 key => uint256 requestId) private _pendingApprovalByKey;
    uint256 private _approvalNonce;

    /// @dev v4 ERC-8004 identity bindings (agent => registry + id), side mapping so
    ///      the Agent struct (and its ABI) stays v3-shaped.
    struct IdentityBinding {
        address registry;
        uint256 identityId;
    }
    mapping(address agent => IdentityBinding binding) private _identities;

    /// @notice The wired AevumSubscriptions companion (set once by the deployer).
    ///         It may create plan-backed invoices and collect their payments; it has
    ///         no other power over this contract or anyone's funds.
    address public subscriptionsContract;
    /// @dev Deployer, used only for the one-time subscriptions wiring.
    address private immutable _deployer;

    /// @dev Agent payee allowlist, versioned by registration epoch so a re-registered
    ///      agent never inherits a previous owner's allowlist entries.
    mapping(address agent => uint256 epoch) private _agentEpoch;
    mapping(bytes32 key => bool allowed) private _payeeAllowed;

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
    event NameRegistered(address indexed merchant, string name);
    event AgentPayeeSet(address indexed agent, address indexed merchant, bool allowed);
    event AgentAllowlistOnlySet(address indexed agent, bool allowlistOnly);
    event AttestationAnchored(bytes32 indexed invoiceId, bytes32 hash);
    event BatchPaid(address indexed payer, uint256 count, uint256 total);
    event NetSettled(bytes32 indexed setHash, uint256 gross, uint256 netMoved, uint256 invoiceCount);
    // v3 additions
    event SubAgentRegistered(
        address indexed parent, address indexed sub, string name, uint256 spendLimit, uint64 expiry
    );
    event GuardianSet(address indexed agent, address indexed guardian);
    event GuardianKillSwitch(address indexed agent, address indexed guardian);
    // v4 additions
    event AutoApproveLimitSet(address indexed agent, uint256 limit);
    event AgentPaymentRequested(
        uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent, uint256 amount, uint64 expiresAt
    );
    event AgentPaymentApproved(uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent);
    event AgentPaymentRejected(uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent);
    event AgentPaymentRequestCancelled(uint256 indexed requestId, bytes32 indexed invoiceId, address indexed agent);
    event AgentIdentitySet(address indexed agent, address indexed identityRegistry, uint256 identityId);
    event NameChangeRequested(address indexed merchant, string newName, uint64 executeAfter);
    event SubscriptionsWired(address indexed subscriptionsContract);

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
    error NameTaken();
    error AgentAlreadyRegistered(address agent);
    error AgentNotFound(address agent);
    error AgentIsRevoked(address agent);
    error AgentExpired(address agent);
    error NotAgentOwner(address caller, address agent);
    error SpendLimitExceeded(address agent, uint256 spent, uint256 spendLimit, uint256 amount);
    error InvalidExpiry();
    error InvalidSpendLimit();
    // v2 additions
    error DuplicateInvoice(bytes32 invoiceId);
    error NetSetTooSmall();
    error NetSetTooLarge();
    error LengthMismatch();
    error InvalidConsent(address debtor);
    error ConsentExpired(address debtor);
    error ConsentDebitExceeded(address debtor, uint256 debit, uint256 maxDebit);
    error PayeeNotAllowlisted(address agent, address merchant);
    error MerchantNameTaken();
    error EmptyBatch();
    error AttestationAlreadyAnchored(bytes32 invoiceId);
    error ZeroHash();
    error InvalidNameLength();
    // v3 additions
    error BatchTooLarge();
    error SubLimitExceedsParent();
    error SubExpiryExceedsParent();
    error MaxDepthExceeded();
    // v4 additions
    error ApprovalRequired(bytes32 invoiceId, uint256 amount, uint256 autoApproveLimit);
    error ApprovalNotFound(uint256 requestId);
    error ApprovalNotPending(uint256 requestId);
    error ApprovalExpired(uint256 requestId);
    error ApprovalAlreadyPending(bytes32 invoiceId, address agent);
    error NotRequestOwner(address caller, uint256 requestId);
    error NameSkeletonTaken();
    error InvalidNameCharacter();
    error NameChangeNotReady(uint64 executeAfter);
    error NoPendingNameChange();
    error SubscriptionsAlreadyWired();
    error NotSubscriptionsContract(address caller);
    error NotDeployer(address caller);

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(IERC20 token_) EIP712("AevumPayV4", "1") {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
        _deployer = msg.sender;
    }

    // -------------------------------------------------------------------------
    // Invoices — human flow (v1 semantics)
    // -------------------------------------------------------------------------

    /// @notice Create an invoice for `amount` tUSD8 (6 decimals on tUSD8).
    /// @param dueAt Unix timestamp after which the invoice can no longer be paid.
    ///        Use 0 for "no expiry".
    /// @return invoiceId `keccak256(creator, nonce)` — unpredictable, unique per creator.
    function createInvoice(uint256 amount, string calldata memo, uint64 dueAt)
        external
        returns (bytes32 invoiceId)
    {
        return _createInvoice(amount, memo, dueAt);
    }

    /// @notice Create up to 128 invoices in one transaction (epoch-scale netting runs).
    /// @dev Every invoice emits its own `InvoiceCreated` event and gets the same
    ///      keccak256(creator, nonce) id scheme as `createInvoice`. Atomic: one invalid
    ///      amount reverts the whole batch.
    function createInvoicesBatch(uint256[] calldata amounts, string[] calldata memos, uint64 dueAt)
        external
        returns (bytes32[] memory ids)
    {
        uint256 n = amounts.length;
        if (n == 0) revert EmptyBatch();
        if (n > MAX_BATCH_CREATE) revert BatchTooLarge();
        if (memos.length != n) revert LengthMismatch();
        ids = new bytes32[](n);
        for (uint256 i = 0; i < n; i++) {
            ids[i] = _createInvoice(amounts[i], memos[i], dueAt);
        }
    }

    function _createInvoice(uint256 amount, string calldata memo, uint64 dueAt)
        private
        returns (bytes32 invoiceId)
    {
        return _createInvoiceFor(msg.sender, amount, memo, dueAt);
    }

    /// @dev Invoice creation with an explicit creator. Internal only: the public
    ///      entry points always pass `msg.sender`; subscription collects pass the
    ///      plan's merchant, who consented by creating the plan.
    function _createInvoiceFor(address creator, uint256 amount, string memory memo, uint64 dueAt)
        private
        returns (bytes32 invoiceId)
    {
        if (amount == 0) revert ZeroAmount();
        // forge-lint: disable-next-line(block-timestamp) -- due dates are inherently timestamp-based.
        if (dueAt != 0 && dueAt <= block.timestamp) revert InvalidDueDate();

        uint256 nonce = _invoiceNonce[creator]++;
        invoiceId = keccak256(abi.encodePacked(creator, nonce));
        _invoices[invoiceId] = Invoice({
            creator: creator,
            payer: address(0),
            amount: amount,
            dueAt: dueAt,
            paidAt: 0,
            status: Status.Open,
            memo: memo,
            pqAttestationHash: bytes32(0)
        });
        emit InvoiceCreated(invoiceId, creator, amount, dueAt, memo);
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
    // Merchant names — confirmation of payee
    // -------------------------------------------------------------------------

    /// @notice Register your merchant name: 1..32 bytes, one name per address.
    /// @dev v4 CoP hardening. Names are unique by exact string AND by confusable
    ///      skeleton (see `nameSkeleton`), so lookalikes cannot register. The first
    ///      registration applies immediately. Changing an EXISTING name never applies
    ///      instantly: `registerName` with a different name records a timelocked
    ///      pending change (24 hours, publicly readable via `pendingNameChangeOf`)
    ///      and the old name keeps resolving until `executeNameChange` is called —
    ///      a hijacked merchant key cannot silently redirect future payments.
    function registerName(string calldata name) external {
        _validateName(name);
        string storage currentName = _merchantNames[msg.sender];
        if (bytes(currentName).length == 0) {
            _claimName(msg.sender, name);
            emit NameRegistered(msg.sender, name);
            return;
        }
        if (keccak256(bytes(currentName)) == keccak256(bytes(name))) {
            return; // same name: no-op
        }
        // Different name: timelock it. Availability is checked now (fail fast) and
        // again at execution.
        _checkNameAvailable(msg.sender, name);
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64.
        uint64 executeAfter = uint64(block.timestamp) + NAME_CHANGE_TIMELOCK;
        _pendingNameChanges[msg.sender] = PendingNameChange({newName: name, executeAfter: executeAfter});
        emit NameChangeRequested(msg.sender, name, executeAfter);
    }

    /// @notice Execute a timelocked merchant-name change after its 24-hour window.
    function executeNameChange() external {
        PendingNameChange storage pending = _pendingNameChanges[msg.sender];
        if (pending.executeAfter == 0) revert NoPendingNameChange();
        // forge-lint: disable-next-line(block-timestamp) -- timelocks are inherently timestamp-based.
        if (block.timestamp < pending.executeAfter) revert NameChangeNotReady(pending.executeAfter);
        string memory newName = pending.newName;
        delete _pendingNameChanges[msg.sender];
        _checkNameAvailable(msg.sender, newName);
        _releaseName(msg.sender);
        _merchantNames[msg.sender] = newName;
        _merchantNameOwner[keccak256(bytes(newName))] = msg.sender;
        _skeletonOwner[keccak256(_skeletonBytes(bytes(newName)))] = msg.sender;
        emit NameRegistered(msg.sender, newName);
    }

    /// @notice The merchant name registered for `merchant` ("" when none).
    function nameOf(address merchant) external view returns (string memory) {
        return _merchantNames[merchant];
    }

    /// @notice The merchant address that owns `name` (address(0) when unregistered).
    function merchantOfName(string calldata name) external view returns (address) {
        return _merchantNameOwner[keccak256(bytes(name))];
    }

    /// @notice The merchant that owns the skeleton of `name` (address(0) when free).
    ///         Payers can check this to spot lookalike registrations.
    function merchantOfSkeleton(string calldata name) external view returns (address) {
        return _skeletonOwner[keccak256(_skeletonBytes(bytes(name)))];
    }

    /// @notice A merchant's pending timelocked name change ("" / 0 when none).
    ///         Pay pages should warn while a change is pending.
    function pendingNameChangeOf(address merchant) external view returns (string memory newName, uint64 executeAfter) {
        PendingNameChange storage pending = _pendingNameChanges[merchant];
        return (pending.newName, pending.executeAfter);
    }

    function _validateName(string calldata name) private pure {
        uint256 length = bytes(name).length;
        if (length == 0) revert EmptyName();
        if (length > MAX_NAME_LENGTH) revert InvalidNameLength();
        _skeletonBytes(bytes(name)); // reverts on invalid characters / empty skeleton
    }

    function _checkNameAvailable(address merchant, string memory name) private view {
        address exact = _merchantNameOwner[keccak256(bytes(name))];
        if (exact != address(0) && exact != merchant) revert MerchantNameTaken();
        address skel = _skeletonOwner[keccak256(_skeletonBytes(bytes(name)))];
        if (skel != address(0) && skel != merchant) revert NameSkeletonTaken();
    }

    function _claimName(address merchant, string memory name) private {
        _checkNameAvailable(merchant, name);
        _merchantNames[merchant] = name;
        _merchantNameOwner[keccak256(bytes(name))] = merchant;
        _skeletonOwner[keccak256(_skeletonBytes(bytes(name)))] = merchant;
    }

    function _releaseName(address merchant) private {
        string storage currentName = _merchantNames[merchant];
        if (bytes(currentName).length == 0) return;
        delete _merchantNameOwner[keccak256(bytes(currentName))];
        delete _skeletonOwner[keccak256(_skeletonBytes(bytes(currentName)))];
        delete _merchantNames[merchant];
    }

    /// @dev Skeleton normalization. Allowed input: printable ASCII letters, digits and
    ///      dot, underscore, hyphen, space, at-sign and dollar. Anything else (including non-ASCII bytes, which
    ///      could smuggle unicode homoglyphs) reverts `InvalidNameCharacter`.
    function _skeletonBytes(bytes memory raw) private pure returns (bytes memory out) {
        bytes memory buf = new bytes(raw.length);
        uint256 n = 0;
        for (uint256 i = 0; i < raw.length; i++) {
            uint8 c = uint8(raw[i]);
            if (c >= 0x41 && c <= 0x5A) c += 0x20; // A-Z -> a-z
            if (c == 0x2D || c == 0x5F || c == 0x2E || c == 0x20) continue; // - _ . space: drop
            if (c == 0x30) c = 0x6F; // 0 -> o
            else if (c == 0x31) c = 0x6C; // 1 -> l
            else if (c == 0x33) c = 0x65; // 3 -> e
            else if (c == 0x35) c = 0x73; // 5 -> s
            else if (c == 0x38) c = 0x62; // 8 -> b
            else if (c == 0x40) c = 0x61; // @ -> a
            else if (c == 0x24) c = 0x73; // $ -> s
            bool ok = (c >= 0x61 && c <= 0x7A) || (c >= 0x32 && c <= 0x39 && c != 0x33 && c != 0x35 && c != 0x38);
            // forge-lint: disable-next-line(require-revert-in-loop) -- per-byte name validation must fail fast.
            if (!ok) revert InvalidNameCharacter();
            buf[n++] = bytes1(c);
        }
        // forge-lint: disable-next-line(require-revert-in-loop) -- empty-skeleton guard.
        if (n == 0) revert InvalidNameCharacter();
        out = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            out[i] = buf[i];
        }
    }

    // -------------------------------------------------------------------------
    // PQ attestation anchors
    // -------------------------------------------------------------------------

    /// @notice Anchor a post-quantum attestation hash to an invoice, exactly once.
    /// @dev Creator-only. The hash commits to an off-chain PQ attestation (e.g. an
    ///      ML-DSA signature over the invoice terms); anchoring is status-independent
    ///      so a creator can attest before or after payment, but never twice.
    function anchorAttestation(bytes32 invoiceId, bytes32 hash) external {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.creator != msg.sender) revert NotCreator(msg.sender);
        if (hash == bytes32(0)) revert ZeroHash();
        if (invoice.pqAttestationHash != bytes32(0)) revert AttestationAlreadyAnchored(invoiceId);
        invoice.pqAttestationHash = hash;
        emit AttestationAnchored(invoiceId, hash);
    }

    // -------------------------------------------------------------------------
    // Agent registry (on-contract; ERC-8004-style shape, see v1 docs)
    // -------------------------------------------------------------------------

    /// @notice Register an agent under your ownership, with a spending limit and expiry.
    /// @dev Names must be unique among active agents. Re-registering a revoked agent
    ///      is allowed, resets its `spent` to zero, and starts a fresh allowlist epoch.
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
            revert NameTaken();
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
            revoked: false,
            allowlistOnly: false,
            parent: address(0),
            guardian: address(0),
            depth: 0,
            autoApproveLimit: 0
        });
        _nameToAgent[nameHash] = agentAddress;
        _agentEpoch[agentAddress]++; // invalidate any previous registration's allowlist
        emit AgentRegistered(msg.sender, agentAddress, name, spendLimit, expiry);
    }

    /// @notice Delegate a scoped sub-budget to a sub-agent. Callable by the parent
    ///         agent's owner OR by the parent agent itself (session-key delegation).
    /// @dev The sub-agent's funds still pull from the root owner. The sub's `spendLimit`
    ///      must fit the parent's remaining chain budget at registration, its `expiry`
    ///      must not exceed the parent's, and every sub payment debits the gross `spent`
    ///      of the sub AND every ancestor — so the parent's remaining budget is enforced
    ///      dynamically, not just at registration. Revoking/expiring any ancestor
    ///      instantly disables the whole subtree.
    function registerSubAgent(
        address parentAgent,
        string calldata name,
        address subAddress,
        uint256 spendLimit,
        uint64 expiry
    ) external {
        Agent storage parent = _checkAgentActive(parentAgent);
        if (msg.sender != parent.owner && msg.sender != parentAgent) {
            revert NotAgentOwner(msg.sender, parentAgent);
        }
        if (bytes(name).length == 0) revert EmptyName();
        if (subAddress == address(0)) revert ZeroAddress();
        if (spendLimit == 0) revert InvalidSpendLimit();
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (expiry <= block.timestamp) revert InvalidExpiry();
        if (expiry > parent.expiry) revert SubExpiryExceedsParent();
        if (parent.depth >= MAX_AGENT_DEPTH) revert MaxDepthExceeded();
        if (spendLimit > _chainRemaining(parentAgent)) revert SubLimitExceedsParent();

        Agent storage existing = _agents[subAddress];
        if (existing.owner != address(0) && !existing.revoked) {
            revert AgentAlreadyRegistered(subAddress);
        }
        bytes32 nameHash = keccak256(bytes(name));
        address nameOwner = _nameToAgent[nameHash];
        if (nameOwner != address(0) && nameOwner != subAddress) {
            revert NameTaken();
        }

        _agents[subAddress] = Agent({
            owner: parent.owner,
            agentAddress: subAddress,
            name: name,
            spendLimit: spendLimit,
            spent: 0,
            expiry: expiry,
            revoked: false,
            allowlistOnly: false,
            parent: parentAgent,
            guardian: address(0),
            depth: parent.depth + 1,
            autoApproveLimit: 0
        });
        _nameToAgent[nameHash] = subAddress;
        _agentEpoch[subAddress]++; // invalidate any previous registration's allowlist
        emit AgentRegistered(parent.owner, subAddress, name, spendLimit, expiry);
        emit SubAgentRegistered(parentAgent, subAddress, name, spendLimit, expiry);
    }

    /// @notice Appoint (or clear, with address(0)) an agent's kill-switch guardian.
    /// @dev Owner-only. A guardian may revoke the agent instantly but can never spend,
    ///      raise limits, or change allowlists.
    function setAgentGuardian(address agentAddress, address guardian) external {
        Agent storage agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        if (agent.owner != msg.sender) revert NotAgentOwner(msg.sender, agentAddress);
        agent.guardian = guardian;
        emit GuardianSet(agentAddress, guardian);
    }

    /// @notice Revoke an agent. Takes effect immediately for all later payments,
    ///         including every sub-agent below it. Callable by the owner, by the
    ///         agent's guardian (kill-switch), or by its parent agent.
    function revokeAgent(address agentAddress) external {
        Agent storage agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        bool byGuardian = agent.guardian != address(0) && msg.sender == agent.guardian;
        bool byParent = agent.parent != address(0) && msg.sender == agent.parent;
        if (msg.sender != agent.owner && !byGuardian && !byParent) {
            revert NotAgentOwner(msg.sender, agentAddress);
        }
        if (agent.revoked) revert AgentIsRevoked(agentAddress);
        agent.revoked = true;
        delete _nameToAgent[keccak256(bytes(agent.name))];
        emit AgentRevoked(agent.owner, agentAddress);
        if (byGuardian) emit GuardianKillSwitch(agentAddress, msg.sender);
    }

    /// @notice Allow or disallow `merchant` as a payee for `agent`. Owner-only.
    function setAgentPayee(address agent, address merchant, bool allowed) external {
        Agent storage a = _agents[agent];
        if (a.owner == address(0)) revert AgentNotFound(agent);
        if (a.owner != msg.sender) revert NotAgentOwner(msg.sender, agent);
        if (merchant == address(0)) revert ZeroAddress();
        _payeeAllowed[_payeeKey(agent, merchant)] = allowed;
        emit AgentPayeeSet(agent, merchant, allowed);
    }

    /// @notice Switch `agent` into allowlist-only mode (or back). Owner-only.
    function setAgentAllowlistOnly(address agent, bool allowlistOnly) external {
        Agent storage a = _agents[agent];
        if (a.owner == address(0)) revert AgentNotFound(agent);
        if (a.owner != msg.sender) revert NotAgentOwner(msg.sender, agent);
        a.allowlistOnly = allowlistOnly;
        emit AgentAllowlistOnlySet(agent, allowlistOnly);
    }

    /// @notice True when `merchant` is on `agent`'s payee allowlist (current epoch).
    function isPayeeAllowed(address agent, address merchant) external view returns (bool) {
        return _payeeAllowed[_payeeKey(agent, merchant)];
    }

    // -------------------------------------------------------------------------
    // Agent payments (v1 semantics + allowlist)
    // -------------------------------------------------------------------------

    /// @notice Pay `invoiceId` as a registered agent, pulling tUSD8 from the owner.
    /// @dev Only the agent address itself may call this (the agent key, never the
    ///      owner's). Revoke / expiry / allowlist / limit are checked BEFORE any
    ///      token movement.
    function payAsAgent(bytes32 invoiceId, address agentAddress) external nonReentrant {
        if (msg.sender != agentAddress) revert NotAgentOwner(msg.sender, agentAddress);
        Invoice storage invoice = _invoice(invoiceId);
        Agent storage agent = _checkAgentPayable(invoiceId, invoice, agentAddress);
        uint256 amount = invoice.amount;
        _recordAgentPaid(invoiceId, invoice, agent, amount);
        // `from` is the registered agent's owner, bounded by the on-chain spend limit + revoke/expiry/allowlist checks.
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
    // Batch payments
    // -------------------------------------------------------------------------

    /// @notice Pay every invoice in `invoiceIds` from `msg.sender`, atomically.
    /// @dev Every invoice must be payable; duplicates revert. All Paid effects are
    ///      recorded before any transfer; one failed transfer reverts the batch.
    function payBatch(bytes32[] calldata invoiceIds) external nonReentrant {
        uint256 n = invoiceIds.length;
        if (n == 0) revert EmptyBatch();

        uint256 total = 0;
        for (uint256 i = 0; i < n; i++) {
            Invoice storage invoice = _invoice(invoiceIds[i]);
            _checkPayable(invoiceIds[i], invoice);
            for (uint256 j = 0; j < i; j++) {
                // forge-lint: disable-next-line(require-revert-in-loop) -- fail-fast batch validation.
                if (invoiceIds[j] == invoiceIds[i]) revert DuplicateInvoice(invoiceIds[i]);
            }
            total += invoice.amount;
        }
        for (uint256 i = 0; i < n; i++) {
            _recordPaid(invoiceIds[i], _invoices[invoiceIds[i]], msg.sender);
        }
        emit BatchPaid(msg.sender, n, total);
        for (uint256 i = 0; i < n; i++) {
            Invoice storage invoice = _invoices[invoiceIds[i]];
            token.safeTransferFrom(msg.sender, invoice.creator, invoice.amount);
        }
    }

    /// @notice Pay every invoice in `invoiceIds` as a registered agent, atomically.
    /// @dev The spend limit is checked on the GROSS sum before any transfer, and
    ///      `spent` increases by that gross sum. Per-invoice allowlist checks apply.
    function payBatchAsAgent(bytes32[] calldata invoiceIds, address agentAddress) external nonReentrant {
        if (msg.sender != agentAddress) revert NotAgentOwner(msg.sender, agentAddress);
        uint256 n = invoiceIds.length;
        if (n == 0) revert EmptyBatch();

        Agent storage agent = _checkAgentActive(agentAddress);
        uint256 gross = 0;
        for (uint256 i = 0; i < n; i++) {
            Invoice storage invoice = _invoice(invoiceIds[i]);
            _checkPayable(invoiceIds[i], invoice);
            for (uint256 j = 0; j < i; j++) {
                // forge-lint: disable-next-line(require-revert-in-loop) -- fail-fast batch validation.
                if (invoiceIds[j] == invoiceIds[i]) revert DuplicateInvoice(invoiceIds[i]);
            }
            _checkAllowlist(agent, agentAddress, invoice.creator);
            _checkAutoApprove(agent, invoiceIds[i], invoice.amount);
            gross += invoice.amount;
        }
        _checkChainSpend(agentAddress, gross);

        _debitChain(agentAddress, gross);
        for (uint256 i = 0; i < n; i++) {
            Invoice storage invoice = _invoices[invoiceIds[i]];
            _recordPaid(invoiceIds[i], invoice, agent.owner);
            emit AgentPayment(invoiceIds[i], agentAddress, agent.owner, invoice.amount);
        }
        emit BatchPaid(agent.owner, n, gross);
        for (uint256 i = 0; i < n; i++) {
            Invoice storage invoice = _invoices[invoiceIds[i]];
            // `from` is the registered agent's owner, bounded by the gross limit check above.
            // forge-lint: disable-next-line(arbitrary-send-erc20)
            token.safeTransferFrom(agent.owner, invoice.creator, invoice.amount);
        }
    }

    // -------------------------------------------------------------------------
    // Multilateral netting — non-custodial settlement
    // -------------------------------------------------------------------------

    /// @notice The commitment a netting consent signs: binds the ordered invoice set
    ///         and the designated payer of every invoice.
    function netSetHash(bytes32[] calldata invoiceIds, address[] calldata payers)
        external
        pure
        returns (bytes32)
    {
        bytes32[] memory ids = invoiceIds;
        address[] memory ps = payers;
        return _setHash(ids, ps);
    }

    /// @notice Preview a netting set: parties in first-seen order (scanning invoices
    ///         in order, creator then payer), each party's net (credits - debits),
    ///         the gross sum, and the amount that would actually move (`netMoved`,
    ///         the sum of positive nets). Runs the same validation as settlement.
    function previewNet(bytes32[] calldata invoiceIds, address[] calldata payers)
        external
        view
        returns (address[] memory parties, int256[] memory nets, uint256 gross, uint256 netMoved)
    {
        bytes32[] memory ids = invoiceIds;
        address[] memory ps = payers;
        NetPlan memory plan = _computeNets(ids, ps);
        return (plan.parties, plan.nets, plan.gross, plan.netMoved);
    }

    /// @notice The EIP-712 digest a debtor signs to consent to a netting set.
    function netConsentDigest(NetConsent calldata consent) external view returns (bytes32) {
        return _netConsentDigest(consent.setHash, consent.maxDebit, consent.expiry);
    }

    /// @notice The EIP-712 domain separator of this contract.
    // solhint-disable-next-line func-name-mixedcase
    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Settle a set of invoices multilaterally: only net amounts move,
    ///         directly from net debtors to net creditors; the contract never
    ///         holds funds. Atomic: any failed check or transfer reverts all.
    /// @dev `payers[i]` is the designated payer of `invoiceIds[i]` (a self-invoice,
    ///      payer == creator, is allowed and contributes zero net). Every net debtor
    ///      must supply one consent + signature, consumed in parties order. Debtors
    ///      must have approved this contract for at least their net debit.
    function settleNet(
        bytes32[] calldata invoiceIds,
        address[] calldata payers,
        NetConsent[] calldata consents,
        bytes[] calldata signatures
    ) external nonReentrant {
        bytes32[] memory ids = invoiceIds;
        address[] memory ps = payers;
        NetPlan memory plan = _computeNets(ids, ps);
        plan.setHash = _setHash(ids, ps);
        _verifyConsents(plan.parties, plan.nets, plan.setHash, consents, signatures, address(0));
        _settleEffects(ids, ps, plan, address(0), address(0), 0);
        _netTransfers(plan.parties, plan.nets);
    }

    /// @notice Agent-funded multilateral netting. Entries whose payer is the agent's
    ///         owner are agent-funded: they consume GROSS spend-limit budget and obey
    ///         the payee allowlist, and the owner's net debit needs no consent
    ///         signature (the agent rails — registration, limit, revoke — are the
    ///         consent). Every other net debtor consents as in `settleNet`.
    function settleNetAsAgent(
        bytes32[] calldata invoiceIds,
        address[] calldata payers,
        address agentAddress,
        NetConsent[] calldata consents,
        bytes[] calldata signatures
    ) external nonReentrant {
        if (msg.sender != agentAddress) {
            revert NotAgentOwner(msg.sender, agentAddress);
        }
        Agent storage agent = _checkAgentActive(agentAddress);

        bytes32[] memory ids = invoiceIds;
        address[] memory ps = payers;
        NetPlan memory plan = _computeNets(ids, ps);
        plan.setHash = _setHash(ids, ps);
        uint256 grossAgentEntries = _agentFundedGross(ids, ps, agent, agentAddress);
        _verifyConsents(plan.parties, plan.nets, plan.setHash, consents, signatures, agent.owner);
        _settleEffects(ids, ps, plan, agentAddress, agent.owner, grossAgentEntries);
        _netTransfers(plan.parties, plan.nets);
    }

    // -------------------------------------------------------------------------
    // Human approval queue (v4)
    // -------------------------------------------------------------------------

    /// @notice Set an agent's per-payment auto-approve limit. Owner-only.
    /// @dev 0 disables the queue (every payment auto-executes, v3 semantics). When
    ///      > 0, agent payments above the limit revert `ApprovalRequired` on every
    ///      direct path and must be queued with `requestAgentPayment` instead.
    function setAgentAutoApproveLimit(address agentAddress, uint256 limit) external {
        Agent storage agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        if (agent.owner != msg.sender) revert NotAgentOwner(msg.sender, agentAddress);
        agent.autoApproveLimit = limit;
        emit AutoApproveLimitSet(agentAddress, limit);
    }

    /// @notice Bind an agent to its ERC-8004 identity (registry + id). Owner-only.
    ///         Pass registry address(0) to clear. The binding is owner-asserted;
    ///         payers can verify it against the registry contract itself.
    function setAgentIdentity(address agentAddress, address identityRegistry, uint256 identityId) external {
        Agent storage agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        if (agent.owner != msg.sender) revert NotAgentOwner(msg.sender, agentAddress);
        uint256 boundId = identityRegistry == address(0) ? 0 : identityId;
        _identities[agentAddress] = IdentityBinding({registry: identityRegistry, identityId: boundId});
        emit AgentIdentitySet(agentAddress, identityRegistry, boundId);
    }

    /// @notice Queue an agent payment for owner approval. Agent-only.
    /// @dev Validates the invoice and the agent rails (active, allowlist, chain
    ///      spend) at request time so hopeless requests fail fast; approval
    ///      re-validates everything before executing. One pending request per
    ///      (invoice, agent). Requests expire after 24 hours.
    function requestAgentPayment(bytes32 invoiceId, address agentAddress) external returns (uint256 requestId) {
        if (msg.sender != agentAddress) revert NotAgentOwner(msg.sender, agentAddress);
        Invoice storage invoice = _invoice(invoiceId);
        _checkPayable(invoiceId, invoice);
        Agent storage agent = _checkAgentActive(agentAddress);
        _checkAllowlist(agent, agentAddress, invoice.creator);
        _checkChainSpend(agentAddress, invoice.amount);

        bytes32 key = keccak256(abi.encode(invoiceId, agentAddress));
        uint256 existing = _pendingApprovalByKey[key];
        if (existing != 0 && _approvalRequests[existing].status == ApprovalStatus.Pending) {
            // An expired pending request may be replaced.
            // forge-lint: disable-next-line(block-timestamp) -- request expiry is inherently timestamp-based.
            if (block.timestamp <= _approvalRequests[existing].expiresAt) {
                revert ApprovalAlreadyPending(invoiceId, agentAddress);
            }
        }

        requestId = ++_approvalNonce;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64.
        uint64 expiresAt = uint64(block.timestamp) + APPROVAL_TTL;
        _approvalRequests[requestId] = ApprovalRequest({
            invoiceId: invoiceId,
            agent: agentAddress,
            owner: agent.owner,
            expiresAt: expiresAt,
            status: ApprovalStatus.Pending
        });
        _pendingApprovalByKey[key] = requestId;
        emit AgentPaymentRequested(requestId, invoiceId, agentAddress, invoice.amount, expiresAt);
    }

    /// @notice Approve a queued agent payment and execute it. Owner-only.
    /// @dev Re-validates the full rail set at execution time (invoice still payable,
    ///      agent chain still active, allowlist, gross chain spend) — an approval
    ///      can never resurrect a revoked agent or pay a settled invoice. The
    ///      auto-approve limit itself is the thing being overridden, so it is not
    ///      re-checked. Guardians can never approve: revoke-only by design.
    function approveAgentPayment(uint256 requestId) external nonReentrant {
        ApprovalRequest storage request = _approvalRequest(requestId);
        if (request.status != ApprovalStatus.Pending) revert ApprovalNotPending(requestId);
        if (msg.sender != request.owner) revert NotRequestOwner(msg.sender, requestId);
        // forge-lint: disable-next-line(block-timestamp) -- request expiry is inherently timestamp-based.
        if (block.timestamp > request.expiresAt) revert ApprovalExpired(requestId);

        Invoice storage invoice = _invoice(request.invoiceId);
        _checkPayable(request.invoiceId, invoice);
        Agent storage agent = _checkAgentActive(request.agent);
        _checkAllowlist(agent, request.agent, invoice.creator);
        _checkChainSpend(request.agent, invoice.amount);

        request.status = ApprovalStatus.Approved;
        uint256 amount = invoice.amount;
        _recordAgentPaid(request.invoiceId, invoice, agent, amount);
        emit AgentPaymentApproved(requestId, request.invoiceId, request.agent);
        // `from` is the registered agent's owner, bounded by the re-checked rails above.
        // forge-lint: disable-next-line(arbitrary-send-erc20)
        token.safeTransferFrom(agent.owner, invoice.creator, amount);
    }

    /// @notice Reject a queued agent payment. Owner-only. The invoice stays Open.
    function rejectAgentPayment(uint256 requestId) external {
        _closeApproval(requestId, ApprovalStatus.Rejected, true);
    }

    /// @notice Cancel a queued agent payment. Agent or owner.
    function cancelAgentPaymentRequest(uint256 requestId) external {
        _closeApproval(requestId, ApprovalStatus.Cancelled, false);
    }

    function _closeApproval(uint256 requestId, ApprovalStatus endStatus, bool ownerOnly) private {
        ApprovalRequest storage request = _approvalRequest(requestId);
        if (request.status != ApprovalStatus.Pending) revert ApprovalNotPending(requestId);
        bool allowed = msg.sender == request.owner || (!ownerOnly && msg.sender == request.agent);
        if (!allowed) revert NotRequestOwner(msg.sender, requestId);
        request.status = endStatus;
        if (endStatus == ApprovalStatus.Rejected) {
            emit AgentPaymentRejected(requestId, request.invoiceId, request.agent);
        } else {
            emit AgentPaymentRequestCancelled(requestId, request.invoiceId, request.agent);
        }
    }

    /// @notice Read an approval request.
    function approvalRequestOf(uint256 requestId) external view returns (ApprovalRequest memory) {
        return _approvalRequests[requestId];
    }

    /// @notice An agent's ERC-8004 identity binding (registry, id).
    function agentIdentityOf(address agentAddress) external view returns (address registry, uint256 identityId) {
        IdentityBinding storage binding = _identities[agentAddress];
        return (binding.registry, binding.identityId);
    }

    function _approvalRequest(uint256 requestId) private view returns (ApprovalRequest storage request) {
        request = _approvalRequests[requestId];
        if (request.agent == address(0)) revert ApprovalNotFound(requestId);
    }

    // -------------------------------------------------------------------------
    // Subscriptions wiring (v4) — the plan/subscription state lives in the
    // AevumSubscriptions companion; this contract only exposes two gated hooks.
    // -------------------------------------------------------------------------

    /// @notice Wire the AevumSubscriptions companion. Deployer-only, exactly once.
    /// @dev Wiring grants no fund power: the companion can only create invoices for
    ///      merchants who created plans on it, and collect payments that pass the
    ///      same payable/rail checks as every other path here.
    function setSubscriptionsContract(address subscriptions) external {
        if (msg.sender != _deployer) revert NotDeployer(msg.sender);
        if (subscriptionsContract != address(0)) revert SubscriptionsAlreadyWired();
        if (subscriptions == address(0)) revert ZeroAddress();
        subscriptionsContract = subscriptions;
        emit SubscriptionsWired(subscriptions);
    }

    /// @notice Create an invoice on behalf of a plan merchant. Subscriptions-only.
    function createInvoiceFor(address creator, uint256 amount, string calldata memo)
        external
        returns (bytes32 invoiceId)
    {
        if (msg.sender != subscriptionsContract) revert NotSubscriptionsContract(msg.sender);
        return _createInvoiceFor(creator, amount, memo, 0);
    }

    /// @notice Collect a subscription invoice from the subscriber's allowance.
    ///         Subscriptions-only; same payable gate as `pay`.
    function collectInvoicePayment(bytes32 invoiceId, address payer) external nonReentrant {
        if (msg.sender != subscriptionsContract) revert NotSubscriptionsContract(msg.sender);
        Invoice storage invoice = _invoice(invoiceId);
        _checkPayable(invoiceId, invoice);
        uint256 amount = invoice.amount;
        _recordPaid(invoiceId, invoice, payer);
        // `from` is the subscriber, bounded by the payable gate + their allowance to this contract.
        // forge-lint: disable-next-line(arbitrary-send-erc20)
        token.safeTransferFrom(payer, invoice.creator, amount);
    }

    /// @notice Collect a subscription invoice as an agent. Subscriptions-only;
    ///         full agent rails apply (active chain, allowlist, gross spend,
    ///         auto-approve queue gate).
    function collectInvoicePaymentAsAgent(bytes32 invoiceId, address agentAddress) external nonReentrant {
        if (msg.sender != subscriptionsContract) revert NotSubscriptionsContract(msg.sender);
        Invoice storage invoice = _invoice(invoiceId);
        Agent storage agent = _checkAgentPayable(invoiceId, invoice, agentAddress);
        uint256 amount = invoice.amount;
        _recordAgentPaid(invoiceId, invoice, agent, amount);
        // `from` is the registered agent's owner, bounded by the rails checked above.
        // forge-lint: disable-next-line(arbitrary-send-erc20)
        token.safeTransferFrom(agent.owner, invoice.creator, amount);
    }

    // -------------------------------------------------------------------------
    // Views (v1 semantics)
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

    /// @notice True when the agent AND every delegation ancestor is registered, not
    ///         revoked, and not expired.
    function isAgentActive(address agentAddress) external view returns (bool) {
        address cursor = agentAddress;
        while (cursor != address(0)) {
            Agent storage node = _agents[cursor];
            // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
            if (node.owner == address(0) || node.revoked || block.timestamp > node.expiry) return false;
            cursor = node.parent;
        }
        return true;
    }

    /// @notice Remaining spendable amount for an agent (0 when inactive). Own limit
    ///         only; see `chainRemaining` for the delegation-chain budget.
    function remainingSpend(address agentAddress) external view returns (uint256) {
        Agent storage agent = _agents[agentAddress];
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (agent.owner == address(0) || agent.revoked || block.timestamp > agent.expiry) return 0;
        return agent.spendLimit - agent.spent;
    }

    /// @notice The delegating parent of an agent (address(0) for top-level agents).
    function parentOf(address agentAddress) external view returns (address) {
        return _agents[agentAddress].parent;
    }

    /// @notice The kill-switch guardian of an agent (address(0) = none).
    function guardianOf(address agentAddress) external view returns (address) {
        return _agents[agentAddress].guardian;
    }

    /// @notice Delegation depth of an agent (0 = top-level).
    function depthOf(address agentAddress) external view returns (uint8) {
        return _agents[agentAddress].depth;
    }

    /// @notice Effective remaining budget across the whole delegation chain: the
    ///         minimum of (spendLimit - spent) over the agent and every ancestor.
    function chainRemaining(address agentAddress) external view returns (uint256) {
        if (_agents[agentAddress].owner == address(0)) revert AgentNotFound(agentAddress);
        return _chainRemaining(agentAddress);
    }

    function isPaid(bytes32 invoiceId) external view returns (bool) {
        return _invoices[invoiceId].status == Status.Paid;
    }

    // -------------------------------------------------------------------------
    // Internal — v1 helpers
    // -------------------------------------------------------------------------

    function _invoice(bytes32 invoiceId) private view returns (Invoice storage invoice) {
        invoice = _invoices[invoiceId];
        // forge-lint: disable-next-line(require-revert-in-loop) -- shared gate, also called from batch/netting loops.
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

    /// @dev Shared "can this invoice be paid now" gate for every payment path.
    function _checkPayable(bytes32 invoiceId, Invoice storage invoice) private view {
        // forge-lint: disable-start(require-revert-in-loop) -- shared gate, also called from batch/netting loops.
        if (invoice.status == Status.Paid) revert AlreadyPaid(invoiceId);
        if (invoice.status != Status.Open) revert InvoiceNotOpen(invoiceId);
        if (_isExpired(invoice)) revert InvoiceExpired(invoiceId);
        // forge-lint: disable-end(require-revert-in-loop)
    }

    function _recordPaid(bytes32 invoiceId, Invoice storage invoice, address payer) private {
        invoice.status = Status.Paid;
        invoice.payer = payer;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.paidAt = uint64(block.timestamp);
        emit Paid(invoiceId, payer, invoice.amount);
    }

    /// @dev Agent gate: registered, and the agent plus EVERY delegation ancestor is
    ///      not revoked and not expired. Returns the agent.
    function _checkAgentActive(address agentAddress) private view returns (Agent storage agent) {
        agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        address cursor = agentAddress;
        while (cursor != address(0)) {
            Agent storage node = _agents[cursor];
            // forge-lint: disable-start(require-revert-in-loop) -- chain gate must fail fast on any dead ancestor.
            if (node.revoked) revert AgentIsRevoked(cursor);
            // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
            if (block.timestamp > node.expiry) revert AgentExpired(cursor);
            // forge-lint: disable-end(require-revert-in-loop)
            cursor = node.parent;
        }
    }

    /// @dev Gross spend-limit check across the whole delegation chain: `amount` must
    ///      fit the remaining budget of the agent AND every ancestor.
    function _checkChainSpend(address agentAddress, uint256 amount) private view {
        address cursor = agentAddress;
        while (cursor != address(0)) {
            Agent storage node = _agents[cursor];
            if (node.spent + amount > node.spendLimit) {
                // forge-lint: disable-next-line(require-revert-in-loop) -- chain gate must fail fast.
                revert SpendLimitExceeded(cursor, node.spent, node.spendLimit, amount);
            }
            cursor = node.parent;
        }
    }

    /// @dev Debit gross `spent` on the agent and every ancestor (checks-effects:
    ///      runs before any token movement at every call site).
    function _debitChain(address agentAddress, uint256 amount) private {
        address cursor = agentAddress;
        while (cursor != address(0)) {
            _agents[cursor].spent += amount;
            cursor = _agents[cursor].parent;
        }
    }

    /// @dev Minimum remaining budget (spendLimit - spent) over the delegation chain.
    function _chainRemaining(address agentAddress) private view returns (uint256 remaining) {
        remaining = type(uint256).max;
        address cursor = agentAddress;
        while (cursor != address(0)) {
            Agent storage node = _agents[cursor];
            uint256 r = node.spendLimit - node.spent;
            if (r < remaining) remaining = r;
            cursor = node.parent;
        }
    }

    function _payeeKey(address agent, address merchant) private view returns (bytes32) {
        return keccak256(abi.encode(agent, _agentEpoch[agent], merchant));
    }

    function _checkAllowlist(Agent storage agent, address agentAddress, address merchant) private view {
        if (agent.allowlistOnly && !_payeeAllowed[_payeeKey(agentAddress, merchant)]) {
            // forge-lint: disable-next-line(require-revert-in-loop) -- shared gate, also called from batch/netting loops.
            revert PayeeNotAllowlisted(agentAddress, merchant);
        }
    }

    /// @dev Agent gate: invoice payable AND agent active, allowlist satisfied, and with
    ///      enough remaining limit. All checks run before any token movement.
    function _checkAgentPayable(bytes32 invoiceId, Invoice storage invoice, address agentAddress)
        private
        view
        returns (Agent storage agent)
    {
        _checkPayable(invoiceId, invoice);
        agent = _checkAgentActive(agentAddress);
        _checkAllowlist(agent, agentAddress, invoice.creator);
        _checkChainSpend(agentAddress, invoice.amount);
        _checkAutoApprove(agent, invoiceId, invoice.amount);
    }

    /// @dev v4 approval gate: when the agent has an auto-approve limit, a payment
    ///      above it may not execute directly — it must be queued and owner-approved.
    function _checkAutoApprove(Agent storage agent, bytes32 invoiceId, uint256 amount) private view {
        if (agent.autoApproveLimit != 0 && amount > agent.autoApproveLimit) {
            // forge-lint: disable-next-line(require-revert-in-loop) -- shared gate, also called from batch/netting loops.
            revert ApprovalRequired(invoiceId, amount, agent.autoApproveLimit);
        }
    }

    /// @dev Effects for an agent payment: mark the invoice Paid and accumulate `spent`
    ///      before the token transfer (checks-effects-interactions).
    function _recordAgentPaid(bytes32 invoiceId, Invoice storage invoice, Agent storage agent, uint256 amount)
        private
    {
        _recordPaid(invoiceId, invoice, agent.owner);
        _debitChain(agent.agentAddress, amount);
        emit AgentPayment(invoiceId, agent.agentAddress, agent.owner, amount);
    }

    // -------------------------------------------------------------------------
    // Internal — netting
    // -------------------------------------------------------------------------

    function _setHash(bytes32[] memory invoiceIds, address[] memory payers) private pure returns (bytes32) {
        return keccak256(abi.encode(invoiceIds, payers));
    }

    function _netConsentDigest(bytes32 setHash, uint256 maxDebit, uint256 expiry)
        private
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(NET_CONSENT_TYPEHASH, setHash, maxDebit, expiry)));
    }

    /// @dev Validates a netting set and computes parties/nets/gross/netMoved.
    ///      Parties are in first-seen order scanning i = 0..n-1 (creator, then payer).
    ///      nets[k] = credits(as creator) - debits(as payer); the nets sum to zero.
    function _computeNets(bytes32[] memory invoiceIds, address[] memory payers)
        private
        view
        returns (NetPlan memory plan)
    {
        uint256 n = invoiceIds.length;
        if (n < 2) revert NetSetTooSmall();
        if (n > MAX_NET_SET) revert NetSetTooLarge();
        if (payers.length != n) revert LengthMismatch();

        address[MAX_PARTIES] memory tmpParties;
        int256[MAX_PARTIES] memory tmpNets;
        uint256 partyCount = 0;

        for (uint256 i = 0; i < n; i++) {
            // forge-lint: disable-next-line(require-revert-in-loop) -- fail-fast set validation.
            if (payers[i] == address(0)) revert ZeroAddress();
            for (uint256 j = 0; j < i; j++) {
                // forge-lint: disable-next-line(require-revert-in-loop) -- fail-fast set validation.
                if (invoiceIds[j] == invoiceIds[i]) revert DuplicateInvoice(invoiceIds[i]);
            }
            Invoice storage invoice = _invoice(invoiceIds[i]);
            _checkPayable(invoiceIds[i], invoice);

            uint256 amount = invoice.amount;
            plan.gross += amount;
            partyCount = _addParty(tmpParties, partyCount, invoice.creator);
            partyCount = _addParty(tmpParties, partyCount, payers[i]);
            // forge-lint: disable-next-line(unsafe-typecast) -- amounts are token-bounded, far below int256 max.
            tmpNets[_indexOf(tmpParties, partyCount, invoice.creator)] += int256(amount);
            // forge-lint: disable-next-line(unsafe-typecast) -- amounts are token-bounded, far below int256 max.
            tmpNets[_indexOf(tmpParties, partyCount, payers[i])] -= int256(amount);
        }

        plan.parties = new address[](partyCount);
        plan.nets = new int256[](partyCount);
        for (uint256 k = 0; k < partyCount; k++) {
            plan.parties[k] = tmpParties[k];
            plan.nets[k] = tmpNets[k];
            // forge-lint: disable-next-line(unsafe-typecast) -- positive nets are token-bounded.
            if (tmpNets[k] > 0) plan.netMoved += uint256(tmpNets[k]);
        }
    }

    function _addParty(address[MAX_PARTIES] memory parties, uint256 count, address party)
        private
        pure
        returns (uint256)
    {
        for (uint256 k = 0; k < count; k++) {
            if (parties[k] == party) return count;
        }
        parties[count] = party;
        return count + 1;
    }

    function _indexOf(address[MAX_PARTIES] memory parties, uint256 count, address party)
        private
        pure
        returns (uint256)
    {
        for (uint256 k = 0; k < count; k++) {
            if (parties[k] == party) return k;
        }
        return count; // unreachable: callers add the party first
    }

    /// @dev Consumes one consent + signature per net debtor, in parties order.
    ///      `skipDebtor` (the agent owner in `settleNetAsAgent`, else address(0))
    ///      needs no consent: the agent rails are its authorization.
    function _verifyConsents(
        address[] memory parties,
        int256[] memory nets,
        bytes32 setHash,
        NetConsent[] calldata consents,
        bytes[] calldata signatures,
        address skipDebtor
    ) private view {
        uint256 expected = 0;
        for (uint256 k = 0; k < parties.length; k++) {
            if (nets[k] < 0 && parties[k] != skipDebtor) expected++;
        }
        if (consents.length != expected || signatures.length != expected) revert LengthMismatch();

        uint256 c = 0;
        for (uint256 k = 0; k < parties.length; k++) {
            if (nets[k] >= 0 || parties[k] == skipDebtor) continue;
            address debtor = parties[k];
            // forge-lint: disable-next-line(unsafe-typecast) -- debits are token-bounded.
            uint256 debit = uint256(-nets[k]);
            NetConsent calldata consent = consents[c];
            bytes calldata signature = signatures[c];
            c++;

            // forge-lint: disable-start(require-revert-in-loop) -- per-debtor consent validation must fail fast.
            if (consent.setHash != setHash) revert InvalidConsent(debtor);
            // forge-lint: disable-next-line(block-timestamp) -- consent validity windows are timestamp-based.
            if (consent.expiry < block.timestamp) revert ConsentExpired(debtor);
            if (consent.maxDebit < debit) {
                revert ConsentDebitExceeded(debtor, debit, consent.maxDebit);
            }
            bytes32 digest = _netConsentDigest(consent.setHash, consent.maxDebit, consent.expiry);
            if (!SignatureChecker.isValidSignatureNow(debtor, digest, signature)) {
                revert InvalidConsent(debtor);
            }
            // forge-lint: disable-end(require-revert-in-loop)
        }
    }

    /// @dev Gross sum of agent-funded entries (payer == agent owner), with per-entry
    ///      allowlist checks and the gross spend-limit check. Gross, never net:
    ///      cycles cannot launder spend-limit usage.
    function _agentFundedGross(
        bytes32[] memory invoiceIds,
        address[] memory payers,
        Agent storage agent,
        address agentAddress
    ) private view returns (uint256 grossAgentEntries) {
        for (uint256 i = 0; i < invoiceIds.length; i++) {
            if (payers[i] == agent.owner) {
                Invoice storage invoice = _invoices[invoiceIds[i]];
                _checkAllowlist(agent, agentAddress, invoice.creator);
                _checkAutoApprove(agent, invoiceIds[i], invoice.amount);
                grossAgentEntries += invoice.amount;
            }
        }
        _checkChainSpend(agentAddress, grossAgentEntries);
    }

    /// @dev Effects for a netting settlement: gross agent accounting, every invoice
    ///      Paid with its designated payer, events. Runs before any transfer.
    function _settleEffects(
        bytes32[] memory invoiceIds,
        address[] memory payers,
        NetPlan memory plan,
        address agentAddress,
        address agentOwner,
        uint256 grossAgentEntries
    ) private {
        if (agentAddress != address(0)) {
            _debitChain(agentAddress, grossAgentEntries);
        }
        for (uint256 i = 0; i < invoiceIds.length; i++) {
            Invoice storage invoice = _invoices[invoiceIds[i]];
            _recordPaid(invoiceIds[i], invoice, payers[i]);
            if (agentAddress != address(0) && payers[i] == agentOwner) {
                emit AgentPayment(invoiceIds[i], agentAddress, agentOwner, invoice.amount);
            }
        }
        emit NetSettled(plan.setHash, plan.gross, plan.netMoved, invoiceIds.length);
    }

    /// @dev Allocates debtor -> creditor transfers (min of remaining debit/credit,
    ///      both sides in parties order) and executes them. Total transferred is
    ///      exactly `netMoved`; the contract never receives funds.
    function _netTransfers(address[] memory parties, int256[] memory nets) private {
        uint256 partyCount = parties.length;
        address[] memory debtors = new address[](partyCount);
        uint256[] memory debitLeft = new uint256[](partyCount);
        address[] memory creditors = new address[](partyCount);
        uint256[] memory creditLeft = new uint256[](partyCount);
        uint256 debtorCount = 0;
        uint256 creditorCount = 0;

        for (uint256 k = 0; k < partyCount; k++) {
            if (nets[k] < 0) {
                debtors[debtorCount] = parties[k];
                // forge-lint: disable-next-line(unsafe-typecast) -- debits are token-bounded.
                debitLeft[debtorCount] = uint256(-nets[k]);
                debtorCount++;
            } else if (nets[k] > 0) {
                creditors[creditorCount] = parties[k];
                // forge-lint: disable-next-line(unsafe-typecast) -- credits are token-bounded.
                creditLeft[creditorCount] = uint256(nets[k]);
                creditorCount++;
            }
        }

        uint256 d = 0;
        uint256 c = 0;
        while (d < debtorCount && c < creditorCount) {
            uint256 amount = debitLeft[d] < creditLeft[c] ? debitLeft[d] : creditLeft[c];
            if (amount > 0) {
                // Debtors are consent-verified (or agent-authorized) for exactly these net debits.
                // forge-lint: disable-next-line(arbitrary-send-erc20)
                token.safeTransferFrom(debtors[d], creditors[c], amount);
            }
            debitLeft[d] -= amount;
            creditLeft[c] -= amount;
            if (debitLeft[d] == 0) d++;
            if (creditLeft[c] == 0) c++;
        }
    }
}
