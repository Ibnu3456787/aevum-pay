// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPay} from "../src/AevumPay.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

/// @notice Adversarial suite: every test is an attack that must fail (or, where
///         marked HONEST, a genuine flow that must still succeed). Attack
///         categories mirror docs/ATTACK-TEST.md. The deployed contract is
///         unchanged by this file — these tests only exercise it.
contract AttackSuiteTest is Test {
    MockUSD8 token;
    AevumPay pay;

    address merchant = makeAddr("merchant");
    address merchant2 = makeAddr("merchant2");
    address attacker = makeAddr("attacker");
    address agent = makeAddr("agent");
    address agent2 = makeAddr("agent2");
    address relayer = makeAddr("relayer");
    address buyer;
    uint256 buyerKey;
    address owner;
    uint256 ownerKey;
    address owner2;
    uint256 owner2Key;

    uint256 constant PRICE = 5e6;
    uint256 constant LIMIT = 20e6;
    uint256 constant SECP256K1_N =
        0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function setUp() public {
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (owner, ownerKey) = makeAddrAndKey("owner");
        (owner2, owner2Key) = makeAddrAndKey("owner2");
        token = new MockUSD8();
        pay = new AevumPay(IERC20(address(token)));
        token.mint(buyer, 100e6);
        token.mint(owner, 100e6);
        token.mint(owner2, 100e6);
        token.mint(attacker, 100e6);
    }

    // ---------- helpers ----------

    function _invoice(uint256 amount, uint64 dueAt) internal returns (bytes32 id) {
        vm.prank(merchant);
        id = pay.createInvoice(amount, "attack target", dueAt);
    }

    function _registerAgent() internal {
        vm.prank(owner);
        pay.registerAgent("helper-1", agent, LIMIT, uint64(block.timestamp + 30 days));
    }

    function _sign(address from, uint256 pk, bytes32 invoiceId, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        return _signFull(from, pk, address(pay), invoiceId, value, 0, validBefore);
    }

    function _signFull(
        address from,
        uint256 pk,
        address to,
        bytes32 invoiceId,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        Signing.Auth memory a = Signing.Auth({
            from: from,
            to: to,
            value: value,
            validAfter: validAfter,
            validBefore: validBefore,
            nonce: pay.authorizationNonce(invoiceId)
        });
        return Signing.signReceive(vm, pk, token.DOMAIN_SEPARATOR(), a);
    }

    function _payHonest(bytes32 id) internal {
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
    }

    // ================= A. pay() — invoice & amount tampering =================

    function test_AttackA1_payNonexistentInvoice() public {
        vm.startPrank(attacker);
        token.approve(address(pay), PRICE);
        vm.expectRevert(AevumPay.InvoiceNotFound.selector);
        pay.pay(keccak256("ghost"), PRICE);
        vm.stopPrank();
    }

    function test_AttackA2_payZeroAmount() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AmountMismatch.selector, id, PRICE, 0));
        pay.pay(id, 0);
    }

    function test_AttackA3_payMaxUintAmount() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.AmountMismatch.selector, id, PRICE, type(uint256).max)
        );
        pay.pay(id, type(uint256).max);
    }

    function test_AttackA4_payRefundedInvoiceAgain() public {
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.startPrank(merchant);
        token.approve(address(pay), PRICE);
        pay.refund(id);
        vm.stopPrank();
        vm.startPrank(attacker);
        token.approve(address(pay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotOpen.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_AttackA5_payCancelledInvoiceGasless() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(merchant);
        pay.cancelInvoice(id);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotOpen.selector, id));
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertFalse(token.authorizationState(buyer, pay.authorizationNonce(id)));
    }

    function test_AttackA6_payExpiredInvoiceAsAgent() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, uint64(block.timestamp + 1 days));
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.warp(block.timestamp + 2 days);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceExpired.selector, id));
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_AttackA7_payWithInsufficientBalance() public {
        bytes32 id = _invoice(PRICE, 0);
        address broke = makeAddr("broke");
        token.mint(broke, PRICE - 1);
        vm.startPrank(broke);
        token.approve(address(pay), PRICE);
        vm.expectRevert();
        pay.pay(id, PRICE);
        vm.stopPrank();
        assertFalse(pay.isPaid(id));
        assertEq(token.balanceOf(merchant), 0);
        assertEq(token.balanceOf(broke), PRICE - 1);
    }

    function test_AttackA8_secondBuyerPaysPaidInvoice() public {
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.startPrank(attacker);
        token.approve(address(pay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AlreadyPaid.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
        assertEq(token.balanceOf(merchant), PRICE); // paid exactly once
    }

    function test_AttackA9_merchantSelfPayCreatesNoMoney() public {
        token.mint(merchant, PRICE);
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(merchant);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        // Self-pay is possible but economically empty: balance unchanged.
        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function test_AttackA10_invoiceIdsUniqueAcrossCreatorsAndNonces() public {
        bytes32[20] memory ids;
        for (uint256 i = 0; i < 10; i++) {
            vm.prank(merchant);
            ids[i] = pay.createInvoice(PRICE, "m1", 0);
            vm.prank(merchant2);
            ids[10 + i] = pay.createInvoice(PRICE, "m2", 0);
        }
        for (uint256 i = 0; i < 20; i++) {
            for (uint256 j = i + 1; j < 20; j++) {
                assertTrue(ids[i] != ids[j]);
            }
        }
    }

    // ================= B. payWithAuthorization() — signature attacks =================

    function test_AttackB1_forgedSignatureWrongKey() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (, uint256 attackerKey) = makeAddrAndKey("attackerKey");
        // Attacker signs, but claims `from` is the buyer.
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, attackerKey, id, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertFalse(pay.isPaid(id));
    }

    function test_AttackB2_authorizationNotYetValid() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 validAfter = block.timestamp + 1 days;
        uint256 deadline = block.timestamp + 2 days;
        (uint8 v, bytes32 r, bytes32 s) =
            _signFull(buyer, buyerKey, address(pay), id, PRICE, validAfter, deadline);
        vm.expectRevert(MockUSD8.AuthorizationNotYetValid.selector);
        pay.payWithAuthorization(id, buyer, validAfter, deadline, v, r, s);
    }

    function test_AttackB3_signatureAddressedToAttacker() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        // Buyer was tricked into signing `to = attacker`; the contract always
        // passes `to = address(this)`, so the signature cannot verify here.
        (uint8 v, bytes32 r, bytes32 s) =
            _signFull(buyer, buyerKey, attacker, id, PRICE, 0, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertEq(token.balanceOf(attacker), 100e6);
    }

    function test_AttackB4_relayerExtendsValidBefore() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline + 30 days, v, r, s);
    }

    function test_AttackB5_relayerSwapsPayer() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        // Submit the buyer's signature as if `owner` were the payer.
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(id, owner, 0, deadline, v, r, s);
        assertEq(token.balanceOf(owner), 100e6);
    }

    function test_AttackB6_replayAuthorizationAfterRefund() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        vm.startPrank(merchant);
        token.approve(address(pay), PRICE);
        pay.refund(id);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotOpen.selector, id));
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_AttackB7_signatureForOtherMerchantsInvoice() public {
        bytes32 idA = _invoice(PRICE, 0);
        vm.prank(merchant2);
        bytes32 idB = pay.createInvoice(PRICE, "other merchant", 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, idA, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(idB, buyer, 0, deadline, v, r, s);
        assertEq(token.balanceOf(merchant2), 0);
    }

    function test_AttackB8_garbageSignature() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        vm.expectRevert();
        pay.payWithAuthorization(id, buyer, 0, deadline, 27, bytes32(uint256(1)), bytes32(uint256(1)));
        assertFalse(pay.isPaid(id));
    }

    function test_AttackB9_malleableSignature() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        bytes32 sMalleable = bytes32(SECP256K1_N - uint256(s));
        uint8 vMalleable = v == 27 ? 28 : 27;
        vm.expectRevert();
        pay.payWithAuthorization(id, buyer, 0, deadline, vMalleable, r, sMalleable);
        assertFalse(pay.isPaid(id));
    }

    function test_AttackB10_validSignatureOnExpiredInvoiceNotConsumed() public {
        bytes32 id = _invoice(PRICE, uint64(block.timestamp + 1 days));
        uint256 deadline = block.timestamp + 7 days;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceExpired.selector, id));
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertFalse(token.authorizationState(buyer, pay.authorizationNonce(id)));
    }

    function test_AttackB11_crossContractReplay() public {
        // A signature bound to this contract's nonce cannot pay an invoice
        // with the same id shape on a second AevumPay instance.
        AevumPay pay2 = new AevumPay(IERC20(address(token)));
        vm.prank(merchant);
        bytes32 id2 = pay2.createInvoice(PRICE, "second contract", 0);
        bytes32 id1 = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id1, PRICE, deadline);
        assertTrue(pay.authorizationNonce(id1) != pay2.authorizationNonce(id2));
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay2.payWithAuthorization(id2, buyer, 0, deadline, v, r, s);
    }

    // ================= C. payAsAgent() — hijacked / rogue agent =================

    function test_AttackC1_overLimitByOneUnit() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        bytes32 over = _invoice(PRICE + 1, 0); // remaining is exactly PRICE
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.SpendLimitExceeded.selector, agent, 3 * PRICE, LIMIT, PRICE + 1)
        );
        pay.payAsAgent(over, agent);
    }

    function test_HonestC2_exactLimitBoundary() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        for (uint256 i = 0; i < 4; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        assertEq(pay.spentOf(agent), LIMIT);
        assertEq(pay.remainingSpend(agent), 0);
        bytes32 oneMore = _invoice(1, 0);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.SpendLimitExceeded.selector, agent, LIMIT, LIMIT, 1)
        );
        pay.payAsAgent(oneMore, agent);
    }

    function test_AttackC3_attackerImpersonatesAgent() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, attacker, agent));
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_AttackC4_agentUsesOtherOwnersAgentSlot() public {
        _registerAgent();
        vm.prank(owner2);
        pay.registerAgent("helper-2", agent2, LIMIT, uint64(block.timestamp + 30 days));
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner2);
        token.approve(address(pay), LIMIT);
        // agent (owner's) tries to spend through agent2's registration.
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, agent, agent2));
        pay.payAsAgent(id, agent2);
        assertEq(token.balanceOf(owner2), 100e6);
    }

    function test_AttackC5_expiredAgentGasless() public {
        vm.prank(owner);
        pay.registerAgent("short", agent, LIMIT, uint64(block.timestamp + 1 days));
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 7 days;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, id, PRICE, deadline);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentExpired.selector, agent));
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);
    }

    function test_AttackC6_agentPaysCancelledInvoice() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(merchant);
        pay.cancelInvoice(id);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotOpen.selector, id));
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_AttackC7_agentPaysAlreadyPaidInvoice() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AlreadyPaid.selector, id));
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_AttackC8_agentPaysNonexistentInvoice() public {
        _registerAgent();
        vm.prank(agent);
        vm.expectRevert(AevumPay.InvoiceNotFound.selector);
        pay.payAsAgent(keccak256("ghost"), agent);
    }

    function test_AttackC9_ownerAllowanceRevokedSecondLayer() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(owner);
        token.approve(address(pay), LIMIT);
        token.approve(address(pay), 0); // owner pulls the ERC-20 allowance
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert();
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), 0);
        assertFalse(pay.isPaid(id));
    }

    function test_AttackC10_ownerBalanceDrained() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(owner);
        token.approve(address(pay), LIMIT);
        token.transfer(attacker, 100e6 - PRICE + 1); // leave PRICE-1
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert();
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), 0);
        assertFalse(pay.isPaid(id));
    }

    function test_AttackC11_agentClaimsOwnerAsAgentAddress() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, agent, owner));
        pay.payAsAgent(id, owner);
    }

    function test_AttackC12_hijackedAgentDamageCappedAtLimit() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6); // even with a huge allowance…
        // …a fully hijacked agent can only ever move LIMIT in total.
        for (uint256 i = 0; i < 4; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        bytes32 fifth = _invoice(PRICE, 0);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.SpendLimitExceeded.selector, agent, LIMIT, LIMIT, PRICE)
        );
        pay.payAsAgent(fifth, agent);
        assertEq(token.balanceOf(owner), 100e6 - LIMIT);
        assertEq(token.balanceOf(merchant), LIMIT);
        assertEq(token.balanceOf(agent), 0); // agent never receives funds
    }

    function test_AttackC13_agentCannotRedirectFunds() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0); // merchant's invoice
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        // Funds land only at the invoice creator — there is no recipient
        // parameter an agent (or a prompt injection driving it) can set.
        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(attacker), 100e6);
        assertEq(token.balanceOf(agent), 0);
    }

    function test_HonestC14_twoAgentsIndependentLimitsAndRevoke() public {
        _registerAgent();
        vm.prank(owner);
        pay.registerAgent("helper-2", agent2, LIMIT, uint64(block.timestamp + 30 days));
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        bytes32 id1 = _invoice(PRICE, 0);
        vm.prank(agent);
        pay.payAsAgent(id1, agent);
        vm.prank(owner);
        pay.revokeAgent(agent);
        bytes32 id2 = _invoice(PRICE, 0);
        vm.prank(agent2);
        pay.payAsAgent(id2, agent2);
        assertEq(pay.spentOf(agent), PRICE);
        assertEq(pay.spentOf(agent2), PRICE);
    }

    function test_AttackC15_reregisteredAgentNewLowerLimitEnforced() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        vm.startPrank(owner);
        pay.revokeAgent(agent);
        pay.registerAgent("helper-1", agent, PRICE, uint64(block.timestamp + 30 days));
        vm.stopPrank();
        bytes32 id2 = _invoice(PRICE, 0);
        vm.prank(agent);
        pay.payAsAgent(id2, agent);
        bytes32 id3 = _invoice(1, 0);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.SpendLimitExceeded.selector, agent, PRICE, PRICE, 1)
        );
        pay.payAsAgent(id3, agent);
    }

    function test_AttackC16_nameReuseAfterRevokeDoesNotResurrectAgent() public {
        _registerAgent();
        vm.prank(owner);
        pay.revokeAgent(agent);
        // Another owner reuses the freed name for a different agent address.
        vm.prank(owner2);
        pay.registerAgent("helper-1", agent2, LIMIT, uint64(block.timestamp + 30 days));
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent); // the revoked original
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentIsRevoked.selector, agent));
        pay.payAsAgent(id, agent);
    }

    // ================= D. payAsAgentWithAuthorization() =================

    function test_AttackD1_agentKeySignsInsteadOfOwner() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (, uint256 agentKey) = makeAddrAndKey("agentKey");
        // Signature by the agent's key, presented as the owner's.
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, agentKey, id, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_AttackD2_gaslessAgentSignatureWrongAmountInvoice() public {
        _registerAgent();
        bytes32 idA = _invoice(PRICE, 0);
        bytes32 idB = _invoice(PRICE + 1e6, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, idA, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payAsAgentWithAuthorization(idB, agent, owner, 0, deadline, v, r, s);
        assertEq(pay.spentOf(agent), 0);
    }

    function test_AttackD3_gaslessAgentOverLimitAfterPartialSpend() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        bytes32 over = _invoice(PRICE + 1, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, over, PRICE + 1, deadline);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.SpendLimitExceeded.selector, agent, 3 * PRICE, LIMIT, PRICE + 1)
        );
        pay.payAsAgentWithAuthorization(over, agent, owner, 0, deadline, v, r, s);
    }

    function test_AttackD4_gaslessAgentReplayCountsOnce() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, id, PRICE, deadline);
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AlreadyPaid.selector, id));
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);
        assertEq(pay.spentOf(agent), PRICE);
        assertEq(token.balanceOf(merchant), PRICE);
    }

    // ================= E. refund() / cancelInvoice() =================

    function test_AttackE1_refundByAgent() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotCreator.selector, agent));
        pay.refund(id);
    }

    function test_AttackE2_refundCancelledInvoice() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(merchant);
        pay.cancelInvoice(id);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotPaid.selector, id));
        pay.refund(id);
    }

    function test_AttackE3_refundExpiredOpenInvoice() public {
        bytes32 id = _invoice(PRICE, uint64(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotPaid.selector, id));
        pay.refund(id);
    }

    function test_AttackE4_refundWithoutMerchantApprovalKeepsPaid() public {
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.prank(merchant); // no approve() given
        vm.expectRevert();
        pay.refund(id);
        assertTrue(pay.isPaid(id)); // failed refund does not flip status
        assertEq(token.balanceOf(merchant), PRICE);
    }

    function test_AttackE5_refundWithInsufficientMerchantBalance() public {
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.startPrank(merchant);
        token.transfer(attacker, PRICE); // merchant spends the money first
        token.approve(address(pay), PRICE);
        vm.expectRevert();
        pay.refund(id);
        vm.stopPrank();
        assertTrue(pay.isPaid(id));
    }

    function test_AttackE6_cancelRefundedInvoice() public {
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.startPrank(merchant);
        token.approve(address(pay), PRICE);
        pay.refund(id);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotOpen.selector, id));
        pay.cancelInvoice(id);
        vm.stopPrank();
    }

    function test_AttackE7_cancelByAgent() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotCreator.selector, agent));
        pay.cancelInvoice(id);
    }

    function test_AttackE8_cancelThenRefund() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(merchant);
        pay.cancelInvoice(id);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotPaid.selector, id));
        pay.refund(id);
        vm.stopPrank();
    }

    // ================= F. registerAgent() / revokeAgent() =================

    function test_AttackF1_registerWithPastExpiry() public {
        vm.warp(1_000_000);
        vm.prank(owner);
        vm.expectRevert(AevumPay.InvalidExpiry.selector);
        pay.registerAgent("past", agent, LIMIT, uint64(block.timestamp - 1));
    }

    function test_AttackF2_otherOwnerRegistersActiveAgent() public {
        _registerAgent();
        vm.prank(owner2);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentAlreadyRegistered.selector, agent));
        pay.registerAgent("stolen", agent, LIMIT, uint64(block.timestamp + 30 days));
    }

    function test_AttackF3_otherOwnerSquatsActiveName() public {
        _registerAgent();
        vm.prank(owner2);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NameTaken.selector, "helper-1"));
        pay.registerAgent("helper-1", agent2, LIMIT, uint64(block.timestamp + 30 days));
    }

    function test_AttackF4_revokeTwice() public {
        _registerAgent();
        vm.startPrank(owner);
        pay.revokeAgent(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentIsRevoked.selector, agent));
        pay.revokeAgent(agent);
        vm.stopPrank();
    }

    function test_AttackF5_revokeByOtherOwner() public {
        _registerAgent();
        vm.prank(owner2);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, owner2, agent));
        pay.revokeAgent(agent);
        assertTrue(pay.isAgentActive(agent));
    }

    function test_AttackF6_contractAsAgentAddressCannotBeInvoked() public {
        vm.prank(owner);
        pay.registerAgent("contract-agent", address(pay), LIMIT, uint64(block.timestamp + 30 days));
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, attacker, address(pay)));
        pay.payAsAgent(id, address(pay));
    }

    function test_AttackF7_maxUintLimitStillBoundedByAllowance() public {
        vm.prank(owner);
        pay.registerAgent("huge", agent, type(uint256).max, uint64(block.timestamp + 30 days));
        bytes32 id = _invoice(PRICE, 0);
        // No ERC-20 allowance: the on-chain limit alone cannot move funds.
        vm.prank(agent);
        vm.expectRevert();
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), 0);
    }

    // ================= G. Reentrancy via malicious token =================

    function test_AttackG1_reentrantTokenCannotDoublePay() public {
        ReentrantToken evil = new ReentrantToken();
        AevumPay payEvil = new AevumPay(IERC20(address(evil)));
        evil.arm(payEvil);
        evil.mint(buyer, 100e6);
        vm.prank(merchant);
        bytes32 id = payEvil.createInvoice(PRICE, "reentrancy", 0);
        evil.setTarget(id, PRICE);
        vm.startPrank(buyer);
        evil.approve(address(payEvil), PRICE);
        payEvil.pay(id, PRICE);
        vm.stopPrank();
        assertTrue(evil.reentryAttempted());
        assertFalse(evil.reentrySucceeded());
        assertEq(evil.balanceOf(merchant), PRICE); // paid exactly once
        assertTrue(payEvil.isPaid(id));
    }

    function test_AttackG2_reentrantTokenCannotDoubleRefund() public {
        ReentrantToken evil = new ReentrantToken();
        AevumPay payEvil = new AevumPay(IERC20(address(evil)));
        evil.arm(payEvil);
        evil.mint(buyer, 100e6);
        vm.prank(merchant);
        bytes32 id = payEvil.createInvoice(PRICE, "reentrancy refund", 0);
        vm.startPrank(buyer);
        evil.approve(address(payEvil), PRICE);
        payEvil.pay(id, PRICE);
        vm.stopPrank();
        evil.setRefundTarget(id);
        vm.startPrank(merchant);
        evil.approve(address(payEvil), PRICE);
        payEvil.refund(id);
        vm.stopPrank();
        assertTrue(evil.reentryAttempted());
        assertFalse(evil.reentrySucceeded());
        assertEq(evil.balanceOf(buyer), 100e6); // refunded exactly once
    }

    // ================= Fuzz =================

    function testFuzz_Attack_wrongAmountAlwaysReverts(uint256 amount) public {
        amount = bound(amount, 0, 1e12);
        vm.assume(amount != PRICE);
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AmountMismatch.selector, id, PRICE, amount));
        pay.pay(id, amount);
    }

    function testFuzz_Attack_agentSpendNeverExceedsLimit(uint256 seed) public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        uint256 rng = seed;
        for (uint256 i = 0; i < 12; i++) {
            rng = uint256(keccak256(abi.encode(rng, i)));
            uint256 amount = bound(rng, 1, 15e6);
            bytes32 id = _invoice(amount, 0);
            vm.prank(agent);
            try pay.payAsAgent(id, agent) {} catch {}
            assertLe(pay.spentOf(agent), LIMIT);
            assertEq(token.balanceOf(merchant), pay.spentOf(agent));
        }
    }

    function testFuzz_Attack_randomSignerCannotPayGasless(uint256 pk) public {
        pk = bound(pk, 1, SECP256K1_N - 1);
        vm.assume(vm.addr(pk) != buyer);
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, pk, id, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
    }

    function testFuzz_Honest_payAtDueBoundary(uint256 offset) public {
        offset = bound(offset, 0, 2 days);
        uint64 dueAt = uint64(block.timestamp + 1 days);
        bytes32 id = _invoice(PRICE, dueAt);
        vm.warp(uint256(dueAt) + offset);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        if (offset == 0) {
            pay.pay(id, PRICE); // at dueAt exactly: still payable
            assertTrue(pay.isPaid(id));
        } else {
            vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceExpired.selector, id));
            pay.pay(id, PRICE);
        }
        vm.stopPrank();
    }

    function testFuzz_Attack_randomCallerCannotRefund(address caller) public {
        vm.assume(caller != merchant);
        bytes32 id = _invoice(PRICE, 0);
        _payHonest(id);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotCreator.selector, caller));
        pay.refund(id);
    }

    function testFuzz_Attack_randomCallerCannotCancel(address caller) public {
        vm.assume(caller != merchant);
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotCreator.selector, caller));
        pay.cancelInvoice(id);
    }
}

/// @dev ERC-20 that tries to re-enter AevumPay during transferFrom.
contract ReentrantToken is MockUSD8 {
    AevumPay public target;
    bytes32 public invoiceId;
    uint256 public amount;
    bool public refundMode;
    bool public reentryAttempted;
    bool public reentrySucceeded;
    bool private _inside;

    function arm(AevumPay target_) external {
        target = target_;
    }

    function setTarget(bytes32 id, uint256 amount_) external {
        invoiceId = id;
        amount = amount_;
        refundMode = false;
    }

    function setRefundTarget(bytes32 id) external {
        invoiceId = id;
        refundMode = true;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        bool ok = super.transferFrom(from, to, value);
        if (!_inside && address(target) != address(0) && invoiceId != bytes32(0)) {
            _inside = true;
            reentryAttempted = true;
            if (refundMode) {
                try target.refund(invoiceId) {
                    reentrySucceeded = true;
                } catch {}
            } else {
                try target.pay(invoiceId, amount) {
                    reentrySucceeded = true;
                } catch {}
            }
            _inside = false;
        }
        return ok;
    }
}
