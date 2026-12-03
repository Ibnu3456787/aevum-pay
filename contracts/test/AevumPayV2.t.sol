// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {AevumPayV2} from "../src/AevumPayV2.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract AevumPayV2Test is Test {
    MockUSD8 token;
    AevumPayV2 pay;

    address merchant = makeAddr("merchant");
    address merchant2 = makeAddr("merchant2");
    address buyer;
    uint256 buyerKey;
    address owner;
    uint256 ownerKey;
    address agent = makeAddr("agent");
    address relayer = makeAddr("relayer");

    address partyA;
    uint256 keyA;
    address partyB;
    uint256 keyB;
    address partyC;
    uint256 keyC;
    address partyD;
    uint256 keyD;

    uint256 constant PRICE = 5e6; // 5 tUSD8
    uint256 constant LIMIT = 50e6; // 50 tUSD8 agent spend limit
    uint256 constant FUND = 1_000e6;

    function setUp() public {
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (owner, ownerKey) = makeAddrAndKey("owner");
        (partyA, keyA) = makeAddrAndKey("partyA");
        (partyB, keyB) = makeAddrAndKey("partyB");
        (partyC, keyC) = makeAddrAndKey("partyC");
        (partyD, keyD) = makeAddrAndKey("partyD");
        token = new MockUSD8();
        pay = new AevumPayV2(IERC20(address(token)));
        token.mint(buyer, FUND);
        token.mint(owner, FUND);
        token.mint(partyA, FUND);
        token.mint(partyB, FUND);
        token.mint(partyC, FUND);
        token.mint(partyD, FUND);
    }

    // ---------- helpers ----------

    function _invoice(address creator, uint256 amount) internal returns (bytes32 id) {
        vm.prank(creator);
        id = pay.createInvoice(amount, "v2 invoice", 0);
    }

    function _registerAgent() internal {
        vm.prank(owner);
        pay.registerAgent("helper-v2", agent, LIMIT, uint64(block.timestamp + 30 days));
        vm.prank(owner);
        token.approve(address(pay), type(uint256).max);
    }

    function _approveMax(address who) internal {
        vm.prank(who);
        token.approve(address(pay), type(uint256).max);
    }

    function _sign3009(address from, uint256 pk, bytes32 invoiceId, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: from,
            to: address(pay),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: pay.authorizationNonce(invoiceId)
        });
        return Signing.signReceive(vm, pk, token.DOMAIN_SEPARATOR(), a);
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

    function _keyOf(address who) internal view returns (uint256) {
        if (who == partyA) return keyA;
        if (who == partyB) return keyB;
        if (who == partyC) return keyC;
        if (who == partyD) return keyD;
        if (who == owner) return ownerKey;
        if (who == buyer) return buyerKey;
        revert("unknown party");
    }

    /// @dev Builds consents for every debtor in preview order (exact maxDebit).
    function _consentsFor(bytes32[] memory ids, address[] memory payers)
        internal
        view
        returns (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures)
    {
        (address[] memory parties, int256[] memory nets,,) = pay.previewNet(ids, payers);
        bytes32 setHash = pay.netSetHash(ids, payers);
        uint256 debtorCount = 0;
        for (uint256 k = 0; k < parties.length; k++) {
            if (nets[k] < 0) debtorCount++;
        }
        consents = new AevumPayV2.NetConsent[](debtorCount);
        signatures = new bytes[](debtorCount);
        uint256 c = 0;
        for (uint256 k = 0; k < parties.length; k++) {
            if (nets[k] >= 0) continue;
            (consents[c], signatures[c]) =
                _consent(_keyOf(parties[k]), setHash, uint256(-nets[k]), block.timestamp + 1 days);
            c++;
        }
    }

    // ---------- v1 parity spot checks ----------

    function test_v1Parity_pay() public {
        bytes32 id = _invoice(merchant, PRICE);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(pay)), 0);
        assertTrue(pay.isPaid(id));
        assertEq(pay.invoiceOf(id).payer, buyer);
        assertEq(pay.invoiceOf(id).pqAttestationHash, bytes32(0));
    }

    function test_v1Parity_payWithAuthorization() public {
        bytes32 id = _invoice(merchant, PRICE);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign3009(buyer, buyerKey, id, PRICE, deadline);
        vm.prank(relayer);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertEq(token.balanceOf(merchant), PRICE);
        assertTrue(pay.isPaid(id));
    }

    function test_v1Parity_refundAndCancel() public {
        bytes32 id = _invoice(merchant, PRICE);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        vm.startPrank(merchant);
        token.approve(address(pay), PRICE);
        pay.refund(id);
        vm.stopPrank();
        assertEq(token.balanceOf(buyer), FUND);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayV2.Status.Refunded));

        bytes32 id2 = _invoice(merchant, PRICE);
        vm.prank(merchant);
        pay.cancelInvoice(id2);
        assertEq(uint8(pay.statusOf(id2)), uint8(AevumPayV2.Status.Cancelled));
    }

    function test_v1Parity_agentPayAndGaslessAgentPay() public {
        _registerAgent();
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(pay.spentOf(agent), PRICE);
        assertFalse(pay.agentOf(agent).allowlistOnly);

        bytes32 id2 = _invoice(merchant, PRICE);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign3009(owner, ownerKey, id2, PRICE, deadline);
        vm.prank(relayer);
        pay.payAsAgentWithAuthorization(id2, agent, owner, 0, deadline, v, r, s);
        assertEq(pay.spentOf(agent), 2 * PRICE);
        assertTrue(pay.isPaid(id2));
    }

    // ---------- merchant names ----------

    function test_registerName_viewsAndEvent() public {
        vm.prank(merchant);
        vm.expectEmit(true, false, false, true, address(pay));
        emit AevumPayV2.NameRegistered(merchant, "toko-berkah");
        pay.registerName("toko-berkah");
        assertEq(pay.nameOf(merchant), "toko-berkah");
        assertEq(pay.merchantOfName("toko-berkah"), merchant);
        assertEq(pay.nameOf(buyer), "");
        assertEq(pay.merchantOfName("nobody"), address(0));
    }

    function test_registerName_takenReverts() public {
        vm.prank(merchant);
        pay.registerName("toko-berkah");
        vm.prank(merchant2);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.MerchantNameTaken.selector, "toko-berkah"));
        pay.registerName("toko-berkah");
    }

    function test_registerName_changeFreesOldName() public {
        vm.startPrank(merchant);
        pay.registerName("old-name");
        pay.registerName("new-name");
        vm.stopPrank();
        assertEq(pay.nameOf(merchant), "new-name");
        assertEq(pay.merchantOfName("old-name"), address(0));
        // The freed name can be taken by someone else.
        vm.prank(merchant2);
        pay.registerName("old-name");
        assertEq(pay.merchantOfName("old-name"), merchant2);
    }

    function test_registerName_sameNameReregisterOk() public {
        vm.startPrank(merchant);
        pay.registerName("toko-berkah");
        pay.registerName("toko-berkah");
        vm.stopPrank();
        assertEq(pay.merchantOfName("toko-berkah"), merchant);
    }

    function test_registerName_lengthBounds() public {
        vm.startPrank(merchant);
        vm.expectRevert(AevumPayV2.EmptyName.selector);
        pay.registerName("");
        vm.expectRevert(AevumPayV2.InvalidNameLength.selector);
        pay.registerName("123456789012345678901234567890123"); // 33 bytes
        pay.registerName("12345678901234567890123456789012"); // 32 bytes: ok
        vm.stopPrank();
        assertEq(pay.nameOf(merchant), "12345678901234567890123456789012");
    }

    // ---------- agent allowlist ----------

    function test_allowlist_defaultOffAgentPaysAnyone() public {
        _registerAgent();
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        assertTrue(pay.isPaid(id));
    }

    function test_allowlist_blocksThenAllows() public {
        _registerAgent();
        vm.startPrank(owner);
        pay.setAgentAllowlistOnly(agent, true);
        vm.stopPrank();
        assertTrue(pay.agentOf(agent).allowlistOnly);
        assertFalse(pay.isPayeeAllowed(agent, merchant));

        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.PayeeNotAllowlisted.selector, agent, merchant));
        pay.payAsAgent(id, agent);
        assertFalse(pay.isPaid(id));
        assertEq(pay.spentOf(agent), 0);

        vm.prank(owner);
        pay.setAgentPayee(agent, merchant, true);
        assertTrue(pay.isPayeeAllowed(agent, merchant));
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        assertTrue(pay.isPaid(id));

        // Disallowing again blocks the next payment.
        vm.prank(owner);
        pay.setAgentPayee(agent, merchant, false);
        bytes32 id2 = _invoice(merchant, PRICE);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.PayeeNotAllowlisted.selector, agent, merchant));
        pay.payAsAgent(id2, agent);
    }

    function test_allowlist_blocksGaslessAgentPay() public {
        _registerAgent();
        vm.prank(owner);
        pay.setAgentAllowlistOnly(agent, true);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign3009(owner, ownerKey, id, PRICE, deadline);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.PayeeNotAllowlisted.selector, agent, merchant));
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_allowlist_ownerOnlyAndKnownAgent() public {
        _registerAgent();
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.NotAgentOwner.selector, buyer, agent));
        pay.setAgentPayee(agent, merchant, true);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.NotAgentOwner.selector, buyer, agent));
        pay.setAgentAllowlistOnly(agent, true);
        address ghost = makeAddr("ghost");
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.AgentNotFound.selector, ghost));
        pay.setAgentPayee(ghost, merchant, true);
    }

    function test_allowlist_reregistrationResetsEpoch() public {
        _registerAgent();
        vm.startPrank(owner);
        pay.setAgentPayee(agent, merchant, true);
        pay.setAgentAllowlistOnly(agent, true);
        pay.revokeAgent(agent);
        pay.registerAgent("helper-v2", agent, LIMIT, uint64(block.timestamp + 30 days));
        vm.stopPrank();
        // Fresh registration: allowlistOnly off, previous payee entries inert.
        assertFalse(pay.agentOf(agent).allowlistOnly);
        assertFalse(pay.isPayeeAllowed(agent, merchant));
        vm.prank(owner);
        pay.setAgentAllowlistOnly(agent, true);
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.PayeeNotAllowlisted.selector, agent, merchant));
        pay.payAsAgent(id, agent);
    }

    // ---------- attestation anchors ----------

    function test_anchorAttestation_onceOnly() public {
        bytes32 id = _invoice(merchant, PRICE);
        bytes32 hash = keccak256("ml-dsa-attestation");
        vm.prank(merchant);
        vm.expectEmit(true, false, false, true, address(pay));
        emit AevumPayV2.AttestationAnchored(id, hash);
        pay.anchorAttestation(id, hash);
        assertEq(pay.invoiceOf(id).pqAttestationHash, hash);

        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.AttestationAlreadyAnchored.selector, id));
        pay.anchorAttestation(id, keccak256("second"));
    }

    function test_anchorAttestation_guards() public {
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.NotCreator.selector, buyer));
        pay.anchorAttestation(id, keccak256("x"));
        vm.prank(merchant);
        vm.expectRevert(AevumPayV2.ZeroHash.selector);
        pay.anchorAttestation(id, bytes32(0));
        vm.prank(merchant);
        vm.expectRevert(AevumPayV2.InvoiceNotFound.selector);
        pay.anchorAttestation(keccak256("ghost"), keccak256("x"));
    }

    function test_anchorAttestation_afterPaymentAllowed() public {
        bytes32 id = _invoice(merchant, PRICE);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        vm.prank(merchant);
        pay.anchorAttestation(id, keccak256("post-payment-attestation"));
        assertEq(pay.invoiceOf(id).pqAttestationHash, keccak256("post-payment-attestation"));
    }

    // ---------- payBatch ----------

    function test_payBatch_paysAll() public {
        bytes32 id1 = _invoice(merchant, PRICE);
        bytes32 id2 = _invoice(merchant2, 3e6);
        bytes32 id3 = _invoice(merchant, 2e6);
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = id1;
        ids[1] = id2;
        ids[2] = id3;

        vm.startPrank(buyer);
        token.approve(address(pay), 10e6);
        vm.expectEmit(true, false, false, true, address(pay));
        emit AevumPayV2.BatchPaid(buyer, 3, 10e6);
        pay.payBatch(ids);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), 7e6);
        assertEq(token.balanceOf(merchant2), 3e6);
        assertEq(token.balanceOf(address(pay)), 0);
        assertTrue(pay.isPaid(id1) && pay.isPaid(id2) && pay.isPaid(id3));
        assertEq(pay.invoiceOf(id2).payer, buyer);
    }

    function test_payBatch_emptyAndDuplicateRevert() public {
        bytes32[] memory empty = new bytes32[](0);
        vm.prank(buyer);
        vm.expectRevert(AevumPayV2.EmptyBatch.selector);
        pay.payBatch(empty);

        bytes32 id = _invoice(merchant, PRICE);
        bytes32[] memory dup = new bytes32[](2);
        dup[0] = id;
        dup[1] = id;
        vm.startPrank(buyer);
        token.approve(address(pay), 2 * PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.DuplicateInvoice.selector, id));
        pay.payBatch(dup);
        vm.stopPrank();
        assertFalse(pay.isPaid(id));
    }

    function test_payBatch_atomicOnCancelledMember() public {
        bytes32 id1 = _invoice(merchant, PRICE);
        bytes32 id2 = _invoice(merchant, PRICE);
        vm.prank(merchant);
        pay.cancelInvoice(id2);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.startPrank(buyer);
        token.approve(address(pay), 2 * PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.InvoiceNotOpen.selector, id2));
        pay.payBatch(ids);
        vm.stopPrank();
        assertFalse(pay.isPaid(id1)); // atomic: nothing was paid
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_payBatch_gasCheaperThanSingles() public {
        uint256 n = 5;
        bytes32[] memory batchIds = new bytes32[](n);
        bytes32[] memory singleIds = new bytes32[](n);
        for (uint256 i = 0; i < n; i++) {
            batchIds[i] = _invoice(merchant, PRICE);
            singleIds[i] = _invoice(merchant, PRICE);
        }
        vm.startPrank(buyer);
        token.approve(address(pay), 100e6);
        // Batch measured first (colder state) so the comparison favors singles.
        uint256 g0 = gasleft();
        pay.payBatch(batchIds);
        uint256 batchGas = g0 - gasleft();
        uint256 singlesGas = 0;
        for (uint256 i = 0; i < n; i++) {
            uint256 s0 = gasleft();
            pay.pay(singleIds[i], PRICE);
            singlesGas += s0 - gasleft();
        }
        vm.stopPrank();
        console2.log("payBatch gas (5 invoices):", batchGas);
        console2.log("5x pay() gas:", singlesGas);
        assertLt(batchGas, singlesGas, "batch must beat sum of singles");
    }

    // ---------- payBatchAsAgent ----------

    function test_payBatchAsAgent_grossAccounting() public {
        _registerAgent();
        bytes32 id1 = _invoice(merchant, 10e6);
        bytes32 id2 = _invoice(merchant2, 7e6);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.prank(agent);
        vm.expectEmit(true, false, false, true, address(pay));
        emit AevumPayV2.BatchPaid(owner, 2, 17e6);
        pay.payBatchAsAgent(ids, agent);
        assertEq(pay.spentOf(agent), 17e6);
        assertEq(token.balanceOf(merchant), 10e6);
        assertEq(token.balanceOf(merchant2), 7e6);
        assertEq(token.balanceOf(owner), FUND - 17e6);
        assertEq(pay.invoiceOf(id1).payer, owner);
    }

    function test_payBatchAsAgent_grossOverLimitReverts() public {
        _registerAgent();
        // Each invoice is under the 50 limit alone; the gross sum (60) is not.
        bytes32 id1 = _invoice(merchant, 30e6);
        bytes32 id2 = _invoice(merchant, 30e6);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.SpendLimitExceeded.selector, agent, 0, LIMIT, 60e6));
        pay.payBatchAsAgent(ids, agent);
        assertFalse(pay.isPaid(id1));
        assertEq(pay.spentOf(agent), 0);
    }

    function test_payBatchAsAgent_allowlistAndCallerChecks() public {
        _registerAgent();
        vm.startPrank(owner);
        pay.setAgentAllowlistOnly(agent, true);
        pay.setAgentPayee(agent, merchant, true);
        vm.stopPrank();
        bytes32 id1 = _invoice(merchant, PRICE);
        bytes32 id2 = _invoice(merchant2, PRICE); // not allowlisted
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.PayeeNotAllowlisted.selector, agent, merchant2));
        pay.payBatchAsAgent(ids, agent);
        assertFalse(pay.isPaid(id1));

        vm.prank(owner); // owner is not the agent key
        vm.expectRevert(abi.encodeWithSelector(AevumPayV2.NotAgentOwner.selector, owner, agent));
        pay.payBatchAsAgent(ids, agent);
    }

    // ---------- netting: views ----------

    function test_netSetHash_matchesManualHash() public view {
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = keccak256("a");
        ids[1] = keccak256("b");
        address[] memory payers = new address[](2);
        payers[0] = partyA;
        payers[1] = partyB;
        assertEq(pay.netSetHash(ids, payers), keccak256(abi.encode(ids, payers)));
    }

    function test_netConsentDigest_bindsFields() public view {
        AevumPayV2.NetConsent memory c1 =
            AevumPayV2.NetConsent({setHash: keccak256("s"), maxDebit: 10, expiry: 123});
        AevumPayV2.NetConsent memory c2 =
            AevumPayV2.NetConsent({setHash: keccak256("s"), maxDebit: 11, expiry: 123});
        assertTrue(pay.netConsentDigest(c1) != pay.netConsentDigest(c2));
        assertTrue(pay.DOMAIN_SEPARATOR() != bytes32(0));
    }

    function test_previewNet_partiesOrderAndNets() public {
        (bytes32[] memory ids, address[] memory payers) = _fourPartyMesh();
        (address[] memory parties, int256[] memory nets, uint256 gross, uint256 netMoved) =
            pay.previewNet(ids, payers);
        assertEq(parties.length, 4);
        assertEq(parties[0], partyA);
        assertEq(parties[1], partyB);
        assertEq(parties[2], partyC);
        assertEq(parties[3], partyD);
        assertEq(nets[0], 9e6);
        assertEq(nets[1], -4e6);
        assertEq(nets[2], 3e6);
        assertEq(nets[3], -8e6);
        assertEq(gross, 32e6);
        assertEq(netMoved, 12e6);
    }

    function _fourPartyMesh() internal returns (bytes32[] memory ids, address[] memory payers) {
        ids = new bytes32[](5);
        payers = new address[](5);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = partyB;
        ids[1] = _invoice(partyB, 6e6);
        payers[1] = partyC;
        ids[2] = _invoice(partyC, 9e6);
        payers[2] = partyD;
        ids[3] = _invoice(partyD, 4e6);
        payers[3] = partyA;
        ids[4] = _invoice(partyA, 3e6);
        payers[4] = partyD;
    }

    // ---------- netting: settlement ----------

    function test_settleNet_threePartyCycleMovesZero() public {
        bytes32[] memory ids = new bytes32[](3);
        address[] memory payers = new address[](3);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = partyB;
        ids[1] = _invoice(partyB, 10e6);
        payers[1] = partyC;
        ids[2] = _invoice(partyC, 10e6);
        payers[2] = partyA;

        // Nobody approves anything: a perfect cycle needs zero token movement.
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory signatures = new bytes[](0);
        vm.expectEmit(true, false, false, true, address(pay));
        emit AevumPayV2.NetSettled(pay.netSetHash(ids, payers), 30e6, 0, 3);
        pay.settleNet(ids, payers, consents, signatures);

        assertEq(token.balanceOf(partyA), FUND);
        assertEq(token.balanceOf(partyB), FUND);
        assertEq(token.balanceOf(partyC), FUND);
        assertEq(token.balanceOf(address(pay)), 0);
        assertTrue(pay.isPaid(ids[0]) && pay.isPaid(ids[1]) && pay.isPaid(ids[2]));
        assertEq(pay.invoiceOf(ids[0]).payer, partyB);
    }

    function test_settleNet_bilateralAsymmetricMovesExactNet() public {
        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = partyB;
        ids[1] = _invoice(partyB, 4e6);
        payers[1] = partyA;
        _approveMax(partyB);

        bytes32 setHash = pay.netSetHash(ids, payers);
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](1);
        bytes[] memory signatures = new bytes[](1);
        // maxDebit exactly equals the net debit (6): boundary must pass.
        (consents[0], signatures[0]) = _consent(keyB, setHash, 6e6, block.timestamp + 1 days);

        vm.expectEmit(true, false, false, true, address(pay));
        emit AevumPayV2.NetSettled(setHash, 14e6, 6e6, 2);
        pay.settleNet(ids, payers, consents, signatures);

        assertEq(token.balanceOf(partyA), FUND + 6e6);
        assertEq(token.balanceOf(partyB), FUND - 6e6);
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function test_settleNet_fourPartyMeshMatchesPreview() public {
        (bytes32[] memory ids, address[] memory payers) = _fourPartyMesh();
        (address[] memory parties, int256[] memory nets,, uint256 netMoved) = pay.previewNet(ids, payers);
        uint256[] memory before = new uint256[](parties.length);
        for (uint256 k = 0; k < parties.length; k++) {
            before[k] = token.balanceOf(parties[k]);
            _approveMax(parties[k]);
        }
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures) = _consentsFor(ids, payers);
        pay.settleNet(ids, payers, consents, signatures);

        uint256 moved = 0;
        for (uint256 k = 0; k < parties.length; k++) {
            int256 delta = int256(token.balanceOf(parties[k])) - int256(before[k]);
            assertEq(delta, nets[k], "party delta must equal preview net");
            if (delta > 0) moved += uint256(delta);
        }
        assertEq(moved, netMoved);
        assertEq(token.balanceOf(address(pay)), 0);
        for (uint256 i = 0; i < ids.length; i++) {
            assertTrue(pay.isPaid(ids[i]));
            assertEq(pay.invoiceOf(ids[i]).payer, payers[i]);
        }
    }

    function test_settleNet_selfInvoiceContributesZero() public {
        bytes32[] memory ids = new bytes32[](3);
        address[] memory payers = new address[](3);
        ids[0] = _invoice(partyA, 5e6);
        payers[0] = partyA; // self-invoice
        ids[1] = _invoice(partyA, 5e6);
        payers[1] = partyB;
        ids[2] = _invoice(partyB, 5e6);
        payers[2] = partyA;
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory signatures = new bytes[](0);
        pay.settleNet(ids, payers, consents, signatures);
        assertEq(token.balanceOf(partyA), FUND);
        assertEq(token.balanceOf(partyB), FUND);
        assertTrue(pay.isPaid(ids[0]));
        assertEq(pay.invoiceOf(ids[0]).payer, partyA);
    }

    function test_settleNet_eightPartyMeshGas() public {
        uint256 nParties = 8;
        address[] memory parties = new address[](nParties);
        uint256[] memory keys = new uint256[](nParties);
        for (uint256 i = 0; i < nParties; i++) {
            keys[i] = 0xA11CE + i * 7919;
            parties[i] = vm.addr(keys[i]);
            token.mint(parties[i], FUND);
            _approveMax(parties[i]);
        }
        // Ring of 8 invoices + 2 chords = 10 invoices.
        bytes32[] memory ids = new bytes32[](10);
        address[] memory payers = new address[](10);
        for (uint256 i = 0; i < 8; i++) {
            ids[i] = _invoice(parties[i], (i + 1) * 1e6);
            payers[i] = parties[(i + 1) % 8];
        }
        ids[8] = _invoice(parties[0], 3e6);
        payers[8] = parties[4];
        ids[9] = _invoice(parties[2], 5e6);
        payers[9] = parties[6];

        (address[] memory pp, int256[] memory nets,, uint256 netMoved) = pay.previewNet(ids, payers);
        bytes32 setHash = pay.netSetHash(ids, payers);
        uint256 debtorCount = 0;
        for (uint256 k = 0; k < pp.length; k++) {
            if (nets[k] < 0) debtorCount++;
        }
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](debtorCount);
        bytes[] memory signatures = new bytes[](debtorCount);
        uint256 c = 0;
        for (uint256 k = 0; k < pp.length; k++) {
            if (nets[k] >= 0) continue;
            uint256 pk = 0;
            for (uint256 i = 0; i < nParties; i++) {
                if (parties[i] == pp[k]) pk = keys[i];
            }
            (consents[c], signatures[c]) = _consent(pk, setHash, uint256(-nets[k]), block.timestamp + 1 days);
            c++;
        }

        uint256[] memory before = new uint256[](pp.length);
        for (uint256 k = 0; k < pp.length; k++) before[k] = token.balanceOf(pp[k]);

        uint256 g0 = gasleft();
        pay.settleNet(ids, payers, consents, signatures);
        uint256 used = g0 - gasleft();
        console2.log("settleNet gas (8 parties, 10 invoices):", used);
        console2.log("netMoved:", netMoved);

        for (uint256 k = 0; k < pp.length; k++) {
            assertEq(int256(token.balanceOf(pp[k])) - int256(before[k]), nets[k]);
        }
        assertEq(token.balanceOf(address(pay)), 0);
    }

    // ---------- netting: agent-funded ----------

    function test_settleNetAsAgent_ownerDebitNeedsNoConsent() public {
        _registerAgent();
        // inv1: M1 <- owner 10 (agent-funded); inv2: owner <- X 4; inv3: X <- M1 7.
        // Nets: M1 +3, owner -6, X +3. Only debtor is the owner -> zero consents.
        bytes32[] memory ids = new bytes32[](3);
        address[] memory payers = new address[](3);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = owner;
        ids[1] = _invoice(owner, 4e6);
        payers[1] = partyB;
        ids[2] = _invoice(partyB, 7e6);
        payers[2] = partyA;

        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory signatures = new bytes[](0);
        vm.prank(agent);
        pay.settleNetAsAgent(ids, payers, agent, consents, signatures);

        assertEq(pay.spentOf(agent), 10e6); // GROSS agent-funded sum, not the 6 net debit
        assertEq(token.balanceOf(owner), FUND - 6e6);
        assertEq(token.balanceOf(partyA), FUND + 3e6);
        assertEq(token.balanceOf(partyB), FUND + 3e6);
        assertEq(token.balanceOf(address(pay)), 0);
        assertTrue(pay.isPaid(ids[0]) && pay.isPaid(ids[1]) && pay.isPaid(ids[2]));
    }

    function test_settleNetAsAgent_otherDebtorStillConsents() public {
        _registerAgent();
        _approveMax(partyC);
        // Adds inv4: M1 <- Y 2. Nets: M1 +5, owner -6, X +3, Y -2.
        bytes32[] memory ids = new bytes32[](4);
        address[] memory payers = new address[](4);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = owner;
        ids[1] = _invoice(owner, 4e6);
        payers[1] = partyB;
        ids[2] = _invoice(partyB, 7e6);
        payers[2] = partyA;
        ids[3] = _invoice(partyA, 2e6);
        payers[3] = partyC;

        // Missing Y's consent: LengthMismatch.
        AevumPayV2.NetConsent[] memory none = new AevumPayV2.NetConsent[](0);
        bytes[] memory noSigs = new bytes[](0);
        vm.prank(agent);
        vm.expectRevert(AevumPayV2.LengthMismatch.selector);
        pay.settleNetAsAgent(ids, payers, agent, none, noSigs);

        bytes32 setHash = pay.netSetHash(ids, payers);
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](1);
        bytes[] memory signatures = new bytes[](1);
        (consents[0], signatures[0]) = _consent(keyC, setHash, 2e6, block.timestamp + 1 days);
        vm.prank(agent);
        pay.settleNetAsAgent(ids, payers, agent, consents, signatures);

        assertEq(pay.spentOf(agent), 10e6);
        assertEq(token.balanceOf(owner), FUND - 6e6);
        assertEq(token.balanceOf(partyA), FUND + 5e6);
        assertEq(token.balanceOf(partyB), FUND + 3e6);
        assertEq(token.balanceOf(partyC), FUND - 2e6);
    }

    // ---------- netting: ERC-1271 consent ----------

    function test_settleNet_erc1271SmartWalletDebtor() public {
        (address walletOwner, uint256 walletKey) = makeAddrAndKey("walletOwner");
        MockSmartWallet wallet = new MockSmartWallet(walletOwner);
        token.mint(address(wallet), FUND);
        _approveMax(address(wallet));

        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        ids[0] = _invoice(partyA, 10e6);
        payers[0] = address(wallet);
        ids[1] = _invoice(address(wallet), 4e6);
        payers[1] = partyA;
        // Nets: A +6, wallet -6. Consent signed by the wallet's owner key (ERC-1271).
        bytes32 setHash = pay.netSetHash(ids, payers);
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](1);
        bytes[] memory signatures = new bytes[](1);
        (consents[0], signatures[0]) = _consent(walletKey, setHash, 6e6, block.timestamp + 1 days);

        pay.settleNet(ids, payers, consents, signatures);
        assertEq(token.balanceOf(partyA), FUND + 6e6);
        assertEq(token.balanceOf(address(wallet)), FUND - 6e6);
        assertEq(token.balanceOf(address(pay)), 0);
    }

    // ---------- fuzz: mesh netting conservation ----------

    function testFuzz_meshNettingConservation(uint256 seed) public {
        uint256 nParties = 2 + (seed % 5); // 2..6 parties
        address[] memory parties = new address[](nParties);
        uint256[] memory pks = new uint256[](nParties);
        for (uint256 i = 0; i < nParties; i++) {
            pks[i] = 1 + (uint256(keccak256(abi.encode(seed, "pk", i))) % 1_000_000);
            parties[i] = vm.addr(pks[i]);
            token.mint(parties[i], 10_000e6);
            _approveMax(parties[i]);
        }
        for (uint256 i = 0; i < nParties; i++) {
            for (uint256 j = i + 1; j < nParties; j++) {
                vm.assume(parties[i] != parties[j]);
            }
        }

        uint256 nInv = 2 + ((seed >> 16) % 7); // 2..8 invoices
        bytes32[] memory ids = new bytes32[](nInv);
        address[] memory payers = new address[](nInv);
        for (uint256 j = 0; j < nInv; j++) {
            uint256 h = uint256(keccak256(abi.encode(seed, "inv", j)));
            address creator = parties[h % nParties];
            address payer = parties[(h >> 32) % nParties];
            uint256 amount = 1 + (h % 50e6);
            ids[j] = _invoice(creator, amount);
            payers[j] = payer;
        }

        (address[] memory pp, int256[] memory nets,, uint256 netMoved) = pay.previewNet(ids, payers);
        uint256[] memory before = new uint256[](pp.length);
        for (uint256 k = 0; k < pp.length; k++) {
            before[k] = token.balanceOf(pp[k]);
        }

        (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures) =
            _meshConsents(pp, nets, parties, pks, pay.netSetHash(ids, payers));
        pay.settleNet(ids, payers, consents, signatures);
        _assertMeshOutcome(pp, nets, before, netMoved, ids);
    }

    function _meshConsents(
        address[] memory pp,
        int256[] memory nets,
        address[] memory parties,
        uint256[] memory pks,
        bytes32 setHash
    ) internal view returns (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures) {
        uint256 debtorCount = 0;
        for (uint256 k = 0; k < pp.length; k++) {
            if (nets[k] < 0) debtorCount++;
        }
        consents = new AevumPayV2.NetConsent[](debtorCount);
        signatures = new bytes[](debtorCount);
        uint256 c = 0;
        for (uint256 k = 0; k < pp.length; k++) {
            if (nets[k] >= 0) continue;
            uint256 pk = 0;
            for (uint256 i = 0; i < parties.length; i++) {
                if (parties[i] == pp[k]) pk = pks[i];
            }
            (consents[c], signatures[c]) = _consent(pk, setHash, uint256(-nets[k]), block.timestamp + 1 days);
            c++;
        }
    }

    function _assertMeshOutcome(
        address[] memory pp,
        int256[] memory nets,
        uint256[] memory before,
        uint256 netMoved,
        bytes32[] memory ids
    ) internal view {
        uint256 sumBefore = 0;
        uint256 sumAfter = 0;
        uint256 moved = 0;
        for (uint256 k = 0; k < pp.length; k++) {
            uint256 afterBal = token.balanceOf(pp[k]);
            sumBefore += before[k];
            sumAfter += afterBal;
            int256 delta = int256(afterBal) - int256(before[k]);
            assertEq(delta, nets[k], "delta must equal preview net");
            if (delta > 0) moved += uint256(delta);
        }
        assertEq(sumAfter, sumBefore, "conservation: total balances unchanged");
        assertEq(moved, netMoved, "moved total must equal netMoved");
        assertEq(token.balanceOf(address(pay)), 0, "contract must hold nothing");
        for (uint256 j = 0; j < ids.length; j++) {
            assertTrue(pay.isPaid(ids[j]));
        }
    }
}

/// @dev Minimal ERC-1271 smart-account wallet: validates iff the owner's EOA key signed.
contract MockSmartWallet {
    address public owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function isValidSignature(bytes32 hash, bytes memory signature) external view returns (bytes4) {
        (address recovered,,) = ECDSA.tryRecover(hash, signature);
        return recovered == owner ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }
}
