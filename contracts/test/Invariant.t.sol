// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPay} from "../src/AevumPay.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Stateful invariant campaign: a handler fires random creates, pays,
///         agent pays, refunds, cancels and revokes at AevumPay while ghost
///         accounting tracks what SHOULD be true. Invariants:
///         1. An agent's `spent` never exceeds its `spendLimit`.
///         2. The contract's token balance is always zero (no escrow, ever).
///         3. Merchant balance == sum(paid) - sum(refunded) at all times.
///         4. Once an invoice is Paid, its payer and amount never change.
contract AevumPayInvariantTest is Test {
    MockUSD8 token;
    AevumPay pay;
    Handler handler;

    function setUp() public {
        token = new MockUSD8();
        pay = new AevumPay(IERC20(address(token)));
        handler = new Handler(token, pay);
        targetContract(address(handler));
    }

    function invariant_agentSpentNeverExceedsLimit() public view {
        AevumPay.Agent memory a = pay.agentOf(handler.agent());
        assertLe(a.spent, a.spendLimit);
    }

    function invariant_contractNeverHoldsFunds() public view {
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function invariant_merchantBalanceMatchesGhostAccounting() public view {
        assertEq(
            token.balanceOf(handler.merchant()),
            handler.ghostPaidTotal() - handler.ghostRefundedTotal()
        );
    }

    function invariant_paidInvoiceTermsImmutable() public view {
        uint256 n = handler.invoiceCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.invoiceIdAt(i);
            address ghostPayer = handler.ghostPayerOf(id);
            if (ghostPayer != address(0)) {
                AevumPay.Invoice memory inv = pay.invoiceOf(id);
                assertEq(inv.payer, ghostPayer);
                assertEq(inv.amount, handler.ghostAmountOf(id));
            }
        }
    }
}

contract Handler is Test {
    MockUSD8 public token;
    AevumPay public pay;

    address public merchant = makeAddr("inv-merchant");
    address public buyer = makeAddr("inv-buyer");
    address public owner = makeAddr("inv-owner");
    address public agent = makeAddr("inv-agent");

    bytes32[] public invoiceIds;
    mapping(bytes32 => address) public ghostPayerOf;
    mapping(bytes32 => uint256) public ghostAmountOf;
    uint256 public ghostPaidTotal;
    uint256 public ghostRefundedTotal;

    uint256 constant LIMIT = 50e6;

    constructor(MockUSD8 token_, AevumPay pay_) {
        token = token_;
        pay = pay_;
        token.mint(buyer, 10_000e6);
        token.mint(owner, 10_000e6);
        vm.prank(owner);
        pay.registerAgent("inv-agent", agent, LIMIT, uint64(block.timestamp + 365 days));
        vm.prank(owner);
        token.approve(address(pay), type(uint256).max);
        vm.prank(buyer);
        token.approve(address(pay), type(uint256).max);
        vm.prank(merchant);
        token.approve(address(pay), type(uint256).max);
    }

    function invoiceCount() external view returns (uint256) {
        return invoiceIds.length;
    }

    function invoiceIdAt(uint256 i) external view returns (bytes32) {
        return invoiceIds[i];
    }

    function createInvoice(uint256 amount) external {
        amount = bound(amount, 1, 20e6);
        vm.prank(merchant);
        bytes32 id = pay.createInvoice(amount, "inv", 0);
        invoiceIds.push(id);
        ghostAmountOf[id] = amount;
    }

    function payInvoice(uint256 idx) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        uint256 amount = ghostAmountOf[id];
        vm.prank(buyer);
        try pay.pay(id, amount) {
            ghostPayerOf[id] = buyer;
            ghostPaidTotal += amount;
        } catch {}
    }

    function payAsAgent(uint256 idx) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        uint256 amount = ghostAmountOf[id];
        vm.prank(agent);
        try pay.payAsAgent(id, agent) {
            ghostPayerOf[id] = owner;
            ghostPaidTotal += amount;
        } catch {}
    }

    function refundInvoice(uint256 idx) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        vm.prank(merchant);
        try pay.refund(id) {
            ghostRefundedTotal += ghostAmountOf[id];
        } catch {}
    }

    function cancelInvoice(uint256 idx) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        vm.prank(merchant);
        try pay.cancelInvoice(id) {} catch {}
    }

    function revokeAndReregister() external {
        vm.startPrank(owner);
        try pay.revokeAgent(agent) {} catch {}
        try pay.registerAgent("inv-agent", agent, LIMIT, uint64(block.timestamp + 365 days)) {}
            catch {}
        vm.stopPrank();
    }
}
