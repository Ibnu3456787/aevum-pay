// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPay} from "../src/AevumPay.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract AevumPayTest is Test {
    MockUSD8 token;
    AevumPay pay;

    address merchant = makeAddr("merchant");
    address buyer;
    uint256 buyerKey;
    address owner;
    uint256 ownerKey;
    address agent = makeAddr("agent");
    address relayer = makeAddr("relayer");

    uint256 constant PRICE = 5e6; // 5 tUSD8
    uint256 constant LIMIT = 20e6; // 20 tUSD8 agent spend limit

    function setUp() public {
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (owner, ownerKey) = makeAddrAndKey("owner");
        token = new MockUSD8();
        pay = new AevumPay(IERC20(address(token)));
        token.mint(buyer, 100e6);
        token.mint(owner, 100e6);
    }

    // ---------- helpers ----------

    function _invoice(uint256 amount, uint64 dueAt) internal returns (bytes32 id) {
        vm.prank(merchant);
        id = pay.createInvoice(amount, "test invoice", dueAt);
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

    // ---------- createInvoice ----------

    function test_createInvoice_storesAmountAndUniqueIds() public {
        vm.startPrank(merchant);
        bytes32 id1 = pay.createInvoice(PRICE, "first", 0);
        bytes32 id2 = pay.createInvoice(PRICE, "second", 0);
        vm.stopPrank();

        assertTrue(id1 != id2);
        AevumPay.Invoice memory inv = pay.invoiceOf(id1);
        assertEq(inv.creator, merchant);
        assertEq(inv.amount, PRICE);
        assertEq(inv.memo, "first");
        assertEq(uint8(inv.status), uint8(AevumPay.Status.Open));
        assertEq(uint8(pay.statusOf(id1)), uint8(AevumPay.Status.Open));
        assertFalse(pay.isPaid(id1));
    }

    function test_createInvoice_revertsOnZeroAmount() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPay.ZeroAmount.selector);
        pay.createInvoice(0, "free?", 0);
    }

    function test_createInvoice_revertsOnPastDueDate() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPay.InvalidDueDate.selector);
        pay.createInvoice(PRICE, "late", uint64(block.timestamp));
    }

    function test_createInvoice_unknownIdReverts() public {
        vm.expectRevert(AevumPay.InvoiceNotFound.selector);
        pay.statusOf(keccak256("nope"));
    }

    // ---------- pay (human, approve + call) ----------

    function test_pay_movesFundsAndRecords() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        vm.expectEmit(true, true, false, true, address(pay));
        emit AevumPay.Paid(id, buyer, PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(pay)), 0);
        assertTrue(pay.isPaid(id));
        AevumPay.Invoice memory inv = pay.invoiceOf(id);
        assertEq(inv.payer, buyer);
        assertEq(inv.amount, PRICE);
        assertEq(inv.paidAt, block.timestamp);
    }

    function test_pay_revertsOnWrongAmount() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE + 1);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AmountMismatch.selector, id, PRICE, PRICE + 1));
        pay.pay(id, PRICE + 1);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AmountMismatch.selector, id, PRICE, PRICE - 1));
        pay.pay(id, PRICE - 1);
        vm.stopPrank();
        assertFalse(pay.isPaid(id));
    }

    function test_pay_revertsOnSecondPayment() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), 2 * PRICE);
        pay.pay(id, PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AlreadyPaid.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
    }

    function test_pay_revertsWithoutApproval() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(buyer);
        vm.expectRevert();
        pay.pay(id, PRICE);
        assertFalse(pay.isPaid(id));
    }

    // ---------- payWithAuthorization (human, gasless) ----------

    function test_payWithAuthorization_relayerSubmits() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);

        vm.prank(relayer); // the buyer never sends a transaction
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(buyer), 95e6);
        assertTrue(pay.isPaid(id));
        assertTrue(token.authorizationState(buyer, pay.authorizationNonce(id)));
    }

    function test_payWithAuthorization_wrongNonceReverts() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        // Sign with a nonce that is NOT authorizationNonce(id).
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(pay),
            value: PRICE,
            validAfter: 0,
            validBefore: deadline,
            nonce: keccak256("random-nonce")
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);

        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertFalse(pay.isPaid(id));
    }

    function test_payWithAuthorization_signatureForOtherInvoiceReverts() public {
        bytes32 idA = _invoice(PRICE, 0);
        bytes32 idB = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, idA, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(idB, buyer, 0, deadline, v, r, s);
        assertFalse(pay.isPaid(idA));
        assertFalse(pay.isPaid(idB));
    }

    function test_payWithAuthorization_cannotChangeAmount() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        // Signature covers PRICE + 1, but the invoice (and the contract) only accepts PRICE.
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE + 1, deadline);

        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_expiredReverts() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        vm.warp(deadline);

        vm.expectRevert(MockUSD8.AuthorizationExpired.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_noReplay() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);

        vm.expectRevert(abi.encodeWithSelector(AevumPay.AlreadyPaid.selector, id));
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
    }

    // ---------- refund ----------

    function test_refund_returnsFundsToPayer() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();

        vm.startPrank(merchant);
        token.approve(address(pay), PRICE);
        vm.expectEmit(true, true, false, true, address(pay));
        emit AevumPay.Refunded(id, buyer, PRICE);
        pay.refund(id);
        vm.stopPrank();

        assertEq(token.balanceOf(buyer), 100e6);
        assertEq(token.balanceOf(merchant), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPay.Status.Refunded));
    }

    function test_refund_revertsWhenNotCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotCreator.selector, buyer));
        pay.refund(id);
    }

    function test_refund_revertsWhenNotPaid() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotPaid.selector, id));
        pay.refund(id);
    }

    function test_refund_revertsTwice() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        vm.startPrank(merchant);
        token.approve(address(pay), 2 * PRICE);
        pay.refund(id);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotPaid.selector, id));
        pay.refund(id);
        vm.stopPrank();
    }

    // ---------- cancel ----------

    function test_cancel_byCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(merchant);
        pay.cancelInvoice(id);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPay.Status.Cancelled));

        // A cancelled invoice can no longer be paid.
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotOpen.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
    }

    function test_cancel_revertsWhenNotCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotCreator.selector, buyer));
        pay.cancelInvoice(id);
    }

    function test_cancel_revertsWhenPaid() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotOpen.selector, id));
        pay.cancelInvoice(id);
    }

    // ---------- expiry ----------

    function test_expiredInvoice_readsExpiredAndCannotBePaid() public {
        bytes32 id = _invoice(PRICE, uint64(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPay.Status.Expired));

        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceExpired.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
    }

    function test_cancelExpiredInvoice_reverts() public {
        bytes32 id = _invoice(PRICE, uint64(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceExpired.selector, id));
        pay.cancelInvoice(id);
    }

    // ---------- agent registry ----------

    function test_registerAgent_storesFields() public {
        _registerAgent();
        AevumPay.Agent memory a = pay.agentOf(agent);
        assertEq(a.owner, owner);
        assertEq(a.name, "helper-1");
        assertEq(a.spendLimit, LIMIT);
        assertEq(a.spent, 0);
        assertFalse(a.revoked);
        assertTrue(pay.isAgentActive(agent));
        assertEq(pay.remainingSpend(agent), LIMIT);
    }

    function test_registerAgent_revertsOnEmptyName() public {
        vm.prank(owner);
        vm.expectRevert(AevumPay.EmptyName.selector);
        pay.registerAgent("", agent, LIMIT, uint64(block.timestamp + 1 days));
    }

    function test_registerAgent_revertsOnZeroAddressOrLimitOrExpiry() public {
        vm.startPrank(owner);
        vm.expectRevert(AevumPay.ZeroAddress.selector);
        pay.registerAgent("x", address(0), LIMIT, uint64(block.timestamp + 1 days));
        vm.expectRevert(AevumPay.InvalidSpendLimit.selector);
        pay.registerAgent("x", agent, 0, uint64(block.timestamp + 1 days));
        vm.expectRevert(AevumPay.InvalidExpiry.selector);
        pay.registerAgent("x", agent, LIMIT, uint64(block.timestamp));
        vm.stopPrank();
    }

    function test_registerAgent_revertsOnDuplicateAgent() public {
        _registerAgent();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentAlreadyRegistered.selector, agent));
        pay.registerAgent("helper-2", agent, LIMIT, uint64(block.timestamp + 1 days));
    }

    function test_registerAgent_revertsOnDuplicateName() public {
        _registerAgent();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NameTaken.selector, "helper-1"));
        pay.registerAgent("helper-1", makeAddr("agent2"), LIMIT, uint64(block.timestamp + 1 days));
    }

    function test_revokeAgent_byOwnerBlocksPayments() public {
        _registerAgent();
        vm.prank(owner);
        pay.revokeAgent(agent);
        assertFalse(pay.isAgentActive(agent));
        assertEq(pay.remainingSpend(agent), 0);

        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentIsRevoked.selector, agent));
        pay.payAsAgent(id, agent);
    }

    function test_revokeAgent_revertsWhenNotOwner() public {
        _registerAgent();
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, buyer, agent));
        pay.revokeAgent(agent);
    }

    function test_revokeAgent_revertsWhenUnknown() public {
        address ghost = makeAddr("ghost");
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentNotFound.selector, ghost));
        pay.revokeAgent(ghost);
    }

    function test_reregisterAfterRevoke_resetsSpent() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), PRICE);

        vm.prank(owner);
        pay.revokeAgent(agent);
        // Same name + same agent can be registered again; spent resets to 0.
        vm.prank(owner);
        pay.registerAgent("helper-1", agent, LIMIT, uint64(block.timestamp + 30 days));
        assertEq(pay.spentOf(agent), 0);
        assertTrue(pay.isAgentActive(agent));
    }

    // ---------- payAsAgent (approve + transferFrom) ----------

    function test_payAsAgent_movesOwnerFundsToMerchant() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);

        vm.prank(agent);
        pay.payAsAgent(id, agent);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(owner), 100e6 - PRICE);
        assertEq(token.balanceOf(address(pay)), 0);
        assertTrue(pay.isPaid(id));
        assertEq(pay.spentOf(agent), PRICE);
        assertEq(pay.remainingSpend(agent), LIMIT - PRICE);
        assertEq(pay.invoiceOf(id).payer, owner);
    }

    function test_payAsAgent_onlyAgentMayCall() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(owner); // the owner is NOT the agent key
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, owner, agent));
        pay.payAsAgent(id, agent);
    }

    function test_payAsAgent_revertsWhenUnregistered() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentNotFound.selector, agent));
        pay.payAsAgent(id, agent);
    }

    function test_payAsAgent_spentAccumulatesAcrossInvoices() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        assertEq(pay.spentOf(agent), 3 * PRICE);
        assertEq(pay.remainingSpend(agent), LIMIT - 3 * PRICE);
    }

    function test_payAsAgent_revertsWhenOverSpendLimit() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        // Spend 15 (3 x 5), leaving 5 of the 20 limit; a 10 invoice exceeds it.
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        bytes32 big = _invoice(10e6, 0);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.SpendLimitExceeded.selector, agent, 3 * PRICE, LIMIT, 10e6)
        );
        pay.payAsAgent(big, agent);
        assertFalse(pay.isPaid(big));
    }

    function test_payAsAgent_revertsWhenSessionExpired() public {
        vm.prank(owner);
        pay.registerAgent("short-lived", agent, LIMIT, uint64(block.timestamp + 1 days));
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.warp(block.timestamp + 2 days);
        assertFalse(pay.isAgentActive(agent));

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentExpired.selector, agent));
        pay.payAsAgent(id, agent);
    }

    // ---------- payAsAgentWithAuthorization (gasless, relayer submits) ----------

    function test_payAsAgentWithAuthorization_relayerSubmits() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, id, PRICE, deadline);

        vm.prank(relayer);
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(owner), 100e6 - PRICE);
        assertEq(pay.spentOf(agent), PRICE);
        assertTrue(pay.isPaid(id));
    }

    function test_payAsAgentWithAuthorization_revertsWhenFromIsNotOwner() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        // Buyer signs, but the buyer is not this agent's owner.
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotAgentOwner.selector, buyer, agent));
        pay.payAsAgentWithAuthorization(id, agent, buyer, 0, deadline, v, r, s);
    }

    function test_payAsAgentWithAuthorization_signatureBoundToInvoice() public {
        _registerAgent();
        bytes32 idA = _invoice(PRICE, 0);
        bytes32 idB = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, idA, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        pay.payAsAgentWithAuthorization(idB, agent, owner, 0, deadline, v, r, s);
        assertFalse(pay.isPaid(idA));
        assertEq(pay.spentOf(agent), 0);
    }

    function test_payAsAgentWithAuthorization_revertsWhenRevoked() public {
        _registerAgent();
        vm.prank(owner);
        pay.revokeAgent(agent);
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, id, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.AgentIsRevoked.selector, agent));
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);
    }

    function test_payAsAgentWithAuthorization_revertsWhenOverLimit() public {
        _registerAgent();
        // One invoice bigger than the whole limit.
        bytes32 big = _invoice(LIMIT + 1, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, big, LIMIT + 1, deadline);

        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.SpendLimitExceeded.selector, agent, 0, LIMIT, LIMIT + 1)
        );
        pay.payAsAgentWithAuthorization(big, agent, owner, 0, deadline, v, r, s);
    }

    // ---------- constructor ----------

    function test_constructor_rejectsZeroToken() public {
        vm.expectRevert(AevumPay.ZeroAddress.selector);
        new AevumPay(IERC20(address(0)));
    }

    // ---------- fuzz ----------

    function testFuzz_payExactAmount(uint256 amount) public {
        amount = bound(amount, 1, 100e6);
        bytes32 id = _invoice(amount, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), amount);
        pay.pay(id, amount);
        vm.stopPrank();
        assertEq(token.balanceOf(merchant), amount);
        assertTrue(pay.isPaid(id));
    }
}
