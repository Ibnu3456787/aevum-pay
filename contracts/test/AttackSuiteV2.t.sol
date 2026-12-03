// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayV2} from "../src/AevumPayV2.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Adversarial suite for AevumPayV2's new surface: netting consents, batch
///         payments, agent allowlists, merchant names, attestation anchors. Every
///         test is an attack that must fail (or, where marked HONEST, a genuine
///         flow that must still succeed).
contract AttackSuiteV2Test is Test {
    MockUSD8 token;
    AevumPayV2 pay;

    address merchant = makeAddr("merchant");
    address attacker;
    uint256 attackerKey;
    address agent = makeAddr("agent");
    address owner;
    uint256 ownerKey;
    address partyA;
    uint256 keyA;
    address partyB;
    uint256 keyB;
    address partyC;
    uint256 keyC;

    uint256 constant PRICE = 5e6;
    uint256 constant LIMIT = 20e6;
    uint256 constant FUND = 1_000e6;
    uint256 constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function setUp() public {
        (attacker, attackerKey) = makeAddrAndKey("attacker");
        (owner, ownerKey) = makeAddrAndKey("owner");
        (partyA, keyA) = makeAddrAndKey("partyA");
        (partyB, keyB) = makeAddrAndKey("partyB");
        (partyC, keyC) = makeAddrAndKey("partyC");
        token = new MockUSD8();
        pay = new AevumPayV2(IERC20(address(token)));
        token.mint(attacker, FUND);
        token.mint(owner, FUND);
        token.mint(partyA, FUND);
        token.mint(partyB, FUND);
        token.mint(partyC, FUND);
    }

    // ---------- helpers ----------

    function _invoice(address creator, uint256 amount) internal returns (bytes32 id) {
        vm.prank(creator);
        id = pay.createInvoice(amount, "attack target", 0);
    }

    function _approveMax(address who) internal {
        vm.prank(who);
        token.approve(address(pay), type(uint256).max);
    }

    function _registerAgent() internal {
        vm.prank(owner);
        pay.registerAgent("helper-v2", agent, LIMIT, uint64(block.timestamp + 30 days));
        _approveMax(owner);
    }

    function _consent(uint256 pk, bytes32 setHash, uint256 maxDebit, uint256 expiry)
        internal
        view
        returns (AevumPayV2.NetConsent memory consent, bytes memory signature)
    {
        consent = AevumPayV2.NetConsent({setHash: setHash, maxDebit: maxDebit, expiry: expiry});
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, pay.netConsentDigest(consent));
        signature = abi.encodePacked(r, s, v);
    }

    /// @dev Bilateral set: A <- B 10, B <- A 4. Nets: A +6, B -6 (B is the debtor).
    function _bilateral() internal returns (bytes32[] memory ids, address[] memory payers) {
        ids = new bytes32[](2);
        payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = partyB;
        ids[1] = _invoice(partyB, 4e6);
        payers[1] = partyA;
        _approveMax(partyB);
    }

    function _oneConsent(AevumPayV2.NetConsent memory c, bytes memory sig)
        internal
        pure
        returns (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures)
    {
        consents = new AevumPayV2.NetConsent[](1);
        consents[0] = c;
        signatures = new bytes[](1);
        signatures[0] = sig;
    }

    // ================= N. Netting consent attacks =================

    function test_AttackN1_forgedConsentWrongKey() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        bytes32 setHash = pay.netSetHash(ids, payers);
        // Attacker signs B's consent.
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(attackerKey, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvalidConsent.selector, partyB));
        pay.settleNet(ids, payers, consents, sigs);
        assertFalse(pay.isPaid(ids[0]));
    }

    function test_AttackN2_consentWrongSetHash() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(keyB, keccak256("other-set"), 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvalidConsent.selector, partyB));
        pay.settleNet(ids, payers, consents, sigs);
    }

    function test_AttackN3_expiredConsent() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        bytes32 setHash = pay.netSetHash(ids, payers);
        uint256 expiry = block.timestamp + 1 hours;
        (AevumPayV2.NetConsent memory c, bytes memory sig) = _consent(keyB, setHash, 6e6, expiry);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.warp(expiry + 1);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.ConsentExpired.selector, partyB));
        pay.settleNet(ids, payers, consents, sigs);
    }

    function test_HonestN3b_consentAtExpiryBoundary() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        bytes32 setHash = pay.netSetHash(ids, payers);
        uint256 expiry = block.timestamp + 1 hours;
        (AevumPayV2.NetConsent memory c, bytes memory sig) = _consent(keyB, setHash, 6e6, expiry);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.warp(expiry); // expiry >= now: still valid
        pay.settleNet(ids, payers, consents, sigs);
        assertEq(token.balanceOf(partyA), FUND + 6e6);
    }

    function test_AttackN4_maxDebitExceeded() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        bytes32 setHash = pay.netSetHash(ids, payers);
        // B consents to at most 5, but the set debits B by 6.
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(keyB, setHash, 5e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.ConsentDebitExceeded.selector, partyB, 6e6, 5e6));
        pay.settleNet(ids, payers, consents, sigs);
    }

    function test_AttackN5_consentReplayAfterSettle() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        bytes32 setHash = pay.netSetHash(ids, payers);
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(keyB, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        pay.settleNet(ids, payers, consents, sigs);
        assertEq(token.balanceOf(partyB), FUND - 6e6);
        // Replaying the same consent on the same set: invoices are Paid.
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.AlreadyPaid.selector, ids[0]));
        pay.settleNet(ids, payers, consents, sigs);
        assertEq(token.balanceOf(partyB), FUND - 6e6); // debited exactly once
    }

    function test_AttackN6_consentReplayOnDifferentSet() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        bytes32 setHash = pay.netSetHash(ids, payers);
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(keyB, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        pay.settleNet(ids, payers, consents, sigs);
        // A fresh, economically identical set has a different setHash: the old
        // consent cannot authorize it.
        (bytes32[] memory ids2, address[] memory payers2) = _bilateral();
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvalidConsent.selector, partyB));
        pay.settleNet(ids2, payers2, consents, sigs);
    }

    function test_AttackN7_swappedConsentsBetweenDebtors() public {
        // Two debtors: B (-4) and C (-8) from the 4-party mesh shape (A,C creditors).
        bytes32[] memory ids = new bytes32[](4);
        address[] memory payers = new address[](4);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = partyB;
        ids[1] = _invoice(partyB, 6e6);
        payers[1] = partyC;
        ids[2] = _invoice(partyC, 9e6);
        payers[2] = partyA;
        ids[3] = _invoice(partyA, 3e6);
        payers[3] = partyC;
        // Nets: A +10-9+3=+4, B -10+6=-4, C -6+9-3=0 -> only B is a debtor.
        // Add one more: C <- B 2 makes C a debtor too.
        bytes32[] memory ids5 = new bytes32[](5);
        address[] memory payers5 = new address[](5);
        for (uint256 i = 0; i < 4; i++) {
            ids5[i] = ids[i];
            payers5[i] = payers[i];
        }
        ids5[4] = _invoice(partyB, 2e6);
        payers5[4] = partyC;
        // Nets now: A +4, B -10+6+2=-2, C -6+9-3-2=-2. Debtors B, C (parties order).
        _approveMax(partyB);
        _approveMax(partyC);
        bytes32 setHash = pay.netSetHash(ids5, payers5);
        (AevumPayV2.NetConsent memory cB, bytes memory sigB) =
            _consent(keyB, setHash, 2e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent memory cC, bytes memory sigC) =
            _consent(keyC, setHash, 2e6, block.timestamp + 1 days);
        // Present them swapped: C's consent first, B's second.
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](2);
        bytes[] memory sigs = new bytes[](2);
        consents[0] = cC;
        sigs[0] = sigC;
        consents[1] = cB;
        sigs[1] = sigB;
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvalidConsent.selector, partyB));
        pay.settleNet(ids5, payers5, consents, sigs);
    }

    function test_AttackN8_highSMalleableConsent() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        bytes32 setHash = pay.netSetHash(ids, payers);
        AevumPayV2.NetConsent memory c =
            AevumPayV2.NetConsent({setHash: setHash, maxDebit: 6e6, expiry: block.timestamp + 1 days});
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keyB, pay.netConsentDigest(c));
        bytes32 sMalleable = bytes32(SECP256K1_N - uint256(s));
        uint8 vMalleable = v == 27 ? 28 : 27;
        bytes memory sig = abi.encodePacked(r, sMalleable, vMalleable);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvalidConsent.selector, partyB));
        pay.settleNet(ids, payers, consents, sigs);
    }

    function test_AttackN9_contractDebtorWithout1271() public {
        NonWalletContract dummy = new NonWalletContract();
        token.mint(address(dummy), FUND);
        vm.prank(address(dummy));
        token.approve(address(pay), type(uint256).max);
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = address(dummy);
        ids[1] = _invoice(address(dummy), 4e6);
        payers[1] = partyA;
        bytes32 setHash = pay.netSetHash(ids, payers);
        // Even a signature by an EOA claiming to act for the contract fails:
        // the contract has no ERC-1271 endpoint.
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(attackerKey, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvalidConsent.selector, address(dummy)));
        pay.settleNet(ids, payers, consents, sigs);
    }

    function test_AttackN10_badMagic1271Wallet() public {
        BadWallet wallet = new BadWallet();
        token.mint(address(wallet), FUND);
        vm.prank(address(wallet));
        token.approve(address(pay), type(uint256).max);
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = address(wallet);
        ids[1] = _invoice(address(wallet), 4e6);
        payers[1] = partyA;
        bytes32 setHash = pay.netSetHash(ids, payers);
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(keyA, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvalidConsent.selector, address(wallet)));
        pay.settleNet(ids, payers, consents, sigs);
    }

    // ================= S. Netting set-shape attacks =================

    function test_AttackS1_duplicateInvoiceInSet() public {
        bytes32 id = _invoice(partyA, 10e6);
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = id;
        payers[0] = partyB;
        ids[1] = id;
        payers[1] = partyC;
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.DuplicateInvoice.selector, id));
        pay.settleNet(ids, payers, consents, sigs);
    }

    function test_AttackS2_cancelledPaidExpiredInSet() public {
        // Cancelled member.
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        vm.prank(partyA);
        pay.cancelInvoice(ids[0]);
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvoiceNotOpen.selector, ids[0]));
        pay.settleNet(ids, payers, consents, sigs);

        // Already-paid member.
        (bytes32[] memory ids2, address[] memory payers2) = _bilateral();
        vm.startPrank(partyB);
        token.approve(address(pay), 10e6);
        pay.pay(ids2[0], 10e6);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.AlreadyPaid.selector, ids2[0]));
        pay.settleNet(ids2, payers2, consents, sigs);

        // Expired member.
        vm.prank(partyA);
        bytes32 expiring = pay.createInvoice(10e6, "expiring", uint64(block.timestamp + 1 days));
        bytes32[] memory ids3 = new bytes32[](2);
        address[] memory payers3 = new address[](2);
        ids3[0] = expiring;
        payers3[0] = partyB;
        ids3[1] = _invoice(partyB, 4e6);
        payers3[1] = partyA;
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvoiceExpired.selector, expiring));
        pay.settleNet(ids3, payers3, consents, sigs);
    }

    function test_AttackS3_setSizeBounds() public {
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        // Size 0 and 1 are too small.
        bytes32[] memory ids0 = new bytes32[](0);
        address[] memory payers0 = new address[](0);
        vm.expectRevert(AevumPayV2.NetSetTooSmall.selector);
        pay.settleNet(ids0, payers0, consents, sigs);
        bytes32[] memory ids1 = new bytes32[](1);
        address[] memory payers1 = new address[](1);
        ids1[0] = _invoice(partyA, PRICE);
        payers1[0] = partyB;
        vm.expectRevert(AevumPayV2.NetSetTooSmall.selector);
        pay.settleNet(ids1, payers1, consents, sigs);
        // Size 33 is too large.
        bytes32[] memory ids33 = new bytes32[](33);
        address[] memory payers33 = new address[](33);
        for (uint256 i = 0; i < 33; i++) {
            ids33[i] = _invoice(partyA, PRICE);
            payers33[i] = partyB;
        }
        vm.expectRevert(AevumPayV2.NetSetTooLarge.selector);
        pay.settleNet(ids33, payers33, consents, sigs);
    }

    function test_AttackS4_lengthMismatches() public {
        (bytes32[] memory ids, address[] memory payers) = _bilateral();
        address[] memory shortPayers = new address[](1);
        shortPayers[0] = partyB;
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.expectRevert(AevumPayV2.LengthMismatch.selector);
        pay.settleNet(ids, shortPayers, consents, sigs);

        // Missing consent for the one debtor.
        vm.expectRevert(AevumPayV2.LengthMismatch.selector);
        pay.settleNet(ids, payers, consents, sigs);

        // Extra consent.
        bytes32 setHash = pay.netSetHash(ids, payers);
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(keyB, setHash, 6e6, block.timestamp + 1 days);
        AevumPayV2.NetConsent[] memory two = new AevumPayV2.NetConsent[](2);
        bytes[] memory twoSigs = new bytes[](2);
        two[0] = c;
        two[1] = c;
        twoSigs[0] = sig;
        twoSigs[1] = sig;
        vm.expectRevert(AevumPayV2.LengthMismatch.selector);
        pay.settleNet(ids, payers, two, twoSigs);

        // Signatures shorter than consents.
        (AevumPayV2.NetConsent[] memory one,) = _oneConsent(c, sig);
        vm.expectRevert(AevumPayV2.LengthMismatch.selector);
        pay.settleNet(ids, payers, one, sigs);
    }

    function test_AttackS5_zeroPayerAndUnknownInvoice() public {
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = address(0);
        ids[1] = _invoice(partyB, 4e6);
        payers[1] = partyA;
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.expectRevert(AevumPayV2.ZeroAddress.selector);
        pay.settleNet(ids, payers, consents, sigs);

        ids[0] = keccak256("ghost");
        payers[0] = partyB;
        vm.expectRevert(AevumPayV2.InvoiceNotFound.selector);
        pay.settleNet(ids, payers, consents, sigs);
    }

    function test_AttackS6_debtorNoAllowanceAtomicRevert() public {
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = partyB; // B never approves
        ids[1] = _invoice(partyB, 4e6);
        payers[1] = partyA;
        bytes32 setHash = pay.netSetHash(ids, payers);
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(keyB, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert();
        pay.settleNet(ids, payers, consents, sigs);
        // Atomicity: NO invoice became Paid, balances untouched.
        assertFalse(pay.isPaid(ids[0]));
        assertFalse(pay.isPaid(ids[1]));
        assertEq(token.balanceOf(partyA), FUND);
        assertEq(token.balanceOf(partyB), FUND);
    }

    function test_AttackS7_debtorInsufficientBalanceAtomicRevert() public {
        (address broke2, uint256 broke2Key) = makeAddrAndKey("broke2");
        token.mint(broke2, 3e6); // net debit will be 6: balance is not enough
        vm.prank(broke2);
        token.approve(address(pay), type(uint256).max);
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = broke2;
        ids[1] = _invoice(broke2, 4e6);
        payers[1] = partyA;
        bytes32 setHash = pay.netSetHash(ids, payers);
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(broke2Key, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        vm.expectRevert();
        pay.settleNet(ids, payers, consents, sigs);
        assertFalse(pay.isPaid(ids[0]));
        assertFalse(pay.isPaid(ids[1]));
        assertEq(token.balanceOf(broke2), 3e6);
        assertEq(token.balanceOf(partyA), FUND);
    }

    // ================= G. Agent netting attacks =================

    function test_AttackG1_grossLimitCannotBeEvadedByCycle() public {
        _registerAgent(); // limit 20
        // Agent-funded gross 25 > limit 20, but owner's NET debit is only 1.
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 25e6);
        payers[0] = owner; // agent-funded
        ids[1] = _invoice(owner, 24e6);
        payers[1] = partyA;
        _approveMax(partyA);
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.SpendLimitExceeded.selector, agent, 0, LIMIT, 25e6));
        pay.settleNetAsAgent(ids, payers, agent, consents, sigs);
        assertEq(pay.spentOf(agent), 0);
        assertFalse(pay.isPaid(ids[0]));
    }

    function test_AttackG2_revokedAgentNetting() public {
        _registerAgent();
        vm.prank(owner);
        pay.revokeAgent(agent);
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = owner;
        ids[1] = _invoice(owner, 4e6);
        payers[1] = partyA;
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.AgentIsRevoked.selector, agent));
        pay.settleNetAsAgent(ids, payers, agent, consents, sigs);
    }

    function test_AttackG3_agentNettingAllowlistBypass() public {
        _registerAgent();
        vm.startPrank(owner);
        pay.setAgentAllowlistOnly(agent, true);
        pay.setAgentPayee(agent, partyB, true); // only B allowlisted, not A
        vm.stopPrank();
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6); // creator A not allowlisted
        payers[0] = owner;
        ids[1] = _invoice(owner, 4e6);
        payers[1] = partyA;
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.PayeeNotAllowlisted.selector, agent, partyA));
        pay.settleNetAsAgent(ids, payers, agent, consents, sigs);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_AttackG4_nonAgentCallsSettleNetAsAgent() public {
        _registerAgent();
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = owner;
        ids[1] = _invoice(owner, 4e6);
        payers[1] = partyA;
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory sigs = new bytes[](0);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.NotAgentOwner.selector, attacker, agent));
        pay.settleNetAsAgent(ids, payers, agent, consents, sigs);
    }

    function test_HonestG5_ownerDirectNettingIsNotAgentBypass() public {
        // The allowlist constrains the AGENT. The owner settling their own debit
        // directly via settleNet with their own consent is legitimate self-spend.
        _registerAgent();
        vm.prank(owner);
        pay.setAgentAllowlistOnly(agent, true); // nobody allowlisted
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = owner;
        ids[1] = _invoice(owner, 4e6);
        payers[1] = partyA;
        bytes32 setHash = pay.netSetHash(ids, payers);
        (AevumPayV2.NetConsent memory c, bytes memory sig) =
            _consent(ownerKey, setHash, 6e6, block.timestamp + 1 days);
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory sigs) = _oneConsent(c, sig);
        pay.settleNet(ids, payers, consents, sigs);
        assertEq(token.balanceOf(partyA), FUND + 6e6);
        assertEq(pay.spentOf(agent), 0); // agent budget untouched: owner acted directly
    }

    function test_AttackG6_agentBatchGrossEvasion() public {
        _registerAgent(); // limit 20
        bytes32 id1 = _invoice(merchant, 15e6);
        bytes32 id2 = _invoice(merchant, 15e6);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.SpendLimitExceeded.selector, agent, 0, LIMIT, 30e6));
        pay.payBatchAsAgent(ids, agent);
        assertEq(pay.spentOf(agent), 0);
    }

    // ================= B. Batch attacks =================

    function test_AttackB1_batchWithPaidMemberAtomic() public {
        bytes32 id1 = _invoice(merchant, PRICE);
        bytes32 id2 = _invoice(merchant, PRICE);
        vm.startPrank(partyB);
        token.approve(address(pay), 10 * PRICE);
        pay.pay(id2, PRICE);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.AlreadyPaid.selector, id2));
        pay.payBatch(ids);
        vm.stopPrank();
        assertFalse(pay.isPaid(id1));
        assertEq(token.balanceOf(merchant), PRICE); // only the honest single pay
    }

    function test_AttackB2_batchInsufficientAllowanceAtomic() public {
        bytes32 id1 = _invoice(merchant, PRICE);
        bytes32 id2 = _invoice(merchant, PRICE);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.startPrank(partyB);
        token.approve(address(pay), PRICE); // only enough for one
        vm.expectRevert();
        pay.payBatch(ids);
        vm.stopPrank();
        assertFalse(pay.isPaid(id1));
        assertFalse(pay.isPaid(id2));
        assertEq(token.balanceOf(merchant), 0);
    }

    // ================= M. Merchant name / attestation attacks =================

    function test_AttackM1_nameSquattingAndFreedNameReuse() public {
        vm.prank(merchant);
        pay.registerName("brand-shop");
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.MerchantNameTaken.selector, "brand-shop"));
        pay.registerName("brand-shop");
        // Merchant moves to a new name; the old one frees up (by design).
        vm.prank(merchant);
        pay.registerName("brand-shop-v2");
        vm.prank(attacker);
        pay.registerName("brand-shop");
        assertEq(pay.merchantOfName("brand-shop"), attacker);
        assertEq(pay.nameOf(merchant), "brand-shop-v2");
    }

    function test_AttackM2_attackerAnchorsAttestation() public {
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.NotCreator.selector, attacker));
        pay.anchorAttestation(id, keccak256("forged-attestation"));
        assertEq(pay.invoiceOf(id).pqAttestationHash, bytes32(0));
    }

    // ================= R. Reentrancy via malicious token =================

    function test_AttackR1_reentrantTokenCannotDoubleSettle() public {
        ReentrantTokenV2 evil = new ReentrantTokenV2();
        AevumPayV2 payEvil = new AevumPayV2(IERC20(address(evil)));
        evil.arm(payEvil);
        evil.mint(partyA, FUND);
        evil.mint(partyB, FUND);

        vm.prank(partyA);
        bytes32 id1 = payEvil.createInvoice(10e6, "r1", 0);
        vm.prank(partyB);
        bytes32 id2 = payEvil.createInvoice(4e6, "r2", 0);
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = id1;
        payers[0] = partyB;
        ids[1] = id2;
        payers[1] = partyA;
        evil.setNetTarget(ids, payers);
        vm.prank(partyB);
        evil.approve(address(payEvil), type(uint256).max);

        bytes32 setHash = payEvil.netSetHash(ids, payers);
        AevumPayV2.NetConsent memory c =
            AevumPayV2.NetConsent({setHash: setHash, maxDebit: 6e6, expiry: block.timestamp + 1 days});
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keyB, payEvil.netConsentDigest(c));
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](1);
        bytes[] memory sigs = new bytes[](1);
        consents[0] = c;
        sigs[0] = abi.encodePacked(r, s, v);

        payEvil.settleNet(ids, payers, consents, sigs);
        assertTrue(evil.reentryAttempted());
        assertFalse(evil.reentrySucceeded());
        assertEq(evil.balanceOf(partyA), FUND + 6e6); // settled exactly once
        assertEq(evil.balanceOf(partyB), FUND - 6e6);
        assertEq(evil.balanceOf(address(payEvil)), 0);
    }

    function test_AttackR2_reentrantTokenCannotDoubleBatch() public {
        ReentrantTokenV2 evil = new ReentrantTokenV2();
        AevumPayV2 payEvil = new AevumPayV2(IERC20(address(evil)));
        evil.arm(payEvil);
        evil.mint(partyB, FUND);
        vm.prank(merchant);
        bytes32 id1 = payEvil.createInvoice(PRICE, "r1", 0);
        vm.prank(merchant);
        bytes32 id2 = payEvil.createInvoice(PRICE, "r2", 0);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        evil.setBatchTarget(ids);
        vm.startPrank(partyB);
        evil.approve(address(payEvil), 2 * PRICE);
        payEvil.payBatch(ids);
        vm.stopPrank();
        assertTrue(evil.reentryAttempted());
        assertFalse(evil.reentrySucceeded());
        assertEq(evil.balanceOf(merchant), 2 * PRICE); // paid exactly once per invoice
    }
}

/// @dev A contract with no ERC-1271 endpoint: cannot consent to netting.
contract NonWalletContract {}

/// @dev ERC-1271 endpoint that always returns the wrong magic value.
contract BadWallet {
    function isValidSignature(bytes32, bytes memory) external pure returns (bytes4) {
        return bytes4(0xdeadbeef);
    }
}

/// @dev ERC-20 that tries to re-enter AevumPayV2 during transferFrom.
contract ReentrantTokenV2 is MockUSD8 {
    AevumPayV2 public target;
    bytes32[] public netIds;
    address[] public netPayers;
    bytes32[] public batchIds;
    bool public batchMode;
    bool public reentryAttempted;
    bool public reentrySucceeded;
    bool private _inside;

    function arm(AevumPayV2 target_) external {
        target = target_;
    }

    function setNetTarget(bytes32[] calldata ids, address[] calldata payers) external {
        netIds = ids;
        netPayers = payers;
        batchMode = false;
    }

    function setBatchTarget(bytes32[] calldata ids) external {
        batchIds = ids;
        batchMode = true;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        bool ok = super.transferFrom(from, to, value);
        if (!_inside && address(target) != address(0)) {
            _inside = true;
            reentryAttempted = true;
            if (batchMode) {
                try target.payBatch(batchIds) {
                    reentrySucceeded = true;
                } catch {}
            } else if (netIds.length > 0) {
                AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
                bytes[] memory sigs = new bytes[](0);
                try target.settleNet(netIds, netPayers, consents, sigs) {
                    reentrySucceeded = true;
                } catch {}
            }
            _inside = false;
        }
        return ok;
    }
}
