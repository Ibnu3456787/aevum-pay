// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayV2} from "../src/AevumPayV2.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Stateful invariant campaign for AevumPayV2: a handler fires random
///         creates, single/batch/agent pays, netting settlements (plain and
///         agent-funded), refunds, cancels, revokes and allowlist toggles while
///         ghost accounting tracks what SHOULD be true. Invariants:
///         1. The contract's token balance is always zero (non-custodial, ever).
///         2. An agent's `spent` never exceeds its `spendLimit` (gross accounting).
///         3. No invoice is ever paid twice; once paid, payer/amount are immutable.
///         4. Token conservation: actor balances always sum to the minted total.
contract AevumPayV2InvariantTest is Test {
    MockUSD8 token;
    AevumPayV2 pay;
    HandlerV2 handler;

    function setUp() public {
        token = new MockUSD8();
        pay = new AevumPayV2(IERC20(address(token)));
        handler = new HandlerV2(token, pay);
        targetContract(address(handler));
    }

    function invariant_contractNeverHoldsFunds() public view {
        assertEq(token.balanceOf(address(pay)), 0);
    }

    function invariant_agentSpentNeverExceedsLimit() public view {
        AevumPayV2.Agent memory a = pay.agentOf(handler.agent());
        assertLe(a.spent, a.spendLimit);
    }

    function invariant_noInvoicePaidTwice() public view {
        uint256 n = handler.invoiceCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.invoiceIdAt(i);
            assertLe(handler.ghostPayCountOf(id), 1);
            address ghostPayer = handler.ghostPayerOf(id);
            if (ghostPayer != address(0)) {
                AevumPayV2.Invoice memory inv = pay.invoiceOf(id);
                assertEq(inv.payer, ghostPayer);
                assertEq(inv.amount, handler.ghostAmountOf(id));
                assertTrue(inv.status == AevumPayV2.Status.Paid || inv.status == AevumPayV2.Status.Refunded);
            }
        }
    }

    function invariant_tokenConservation() public view {
        uint256 sum = token.balanceOf(address(pay)) + token.balanceOf(handler.owner())
            + token.balanceOf(handler.agent());
        for (uint256 i = 0; i < 3; i++) {
            sum += token.balanceOf(handler.partyAt(i));
        }
        assertEq(sum, handler.totalMinted());
    }
}

contract HandlerV2 is Test {
    MockUSD8 public token;
    AevumPayV2 public pay;

    address[3] public parties;
    uint256[3] public partyKeys;
    address public owner;
    uint256 public ownerKey;
    address public agent = makeAddr("inv2-agent");

    bytes32[] public invoiceIds;
    mapping(bytes32 => address) public ghostPayerOf;
    mapping(bytes32 => address) public ghostCreatorOf;
    mapping(bytes32 => uint256) public ghostAmountOf;
    mapping(bytes32 => uint256) public ghostPayCountOf;
    uint256 public totalMinted;

    uint256 constant LIMIT = 50e6;
    uint256 constant FUND = 100_000e6;

    constructor(MockUSD8 token_, AevumPayV2 pay_) {
        token = token_;
        pay = pay_;
        for (uint256 i = 0; i < 3; i++) {
            partyKeys[i] = 0xB0B + i * 104729;
            parties[i] = vm.addr(partyKeys[i]);
            token.mint(parties[i], FUND);
            totalMinted += FUND;
            vm.prank(parties[i]);
            token.approve(address(pay), type(uint256).max);
        }
        ownerKey = 0xCAFE;
        owner = vm.addr(ownerKey);
        token.mint(owner, FUND);
        totalMinted += FUND;
        vm.prank(owner);
        token.approve(address(pay), type(uint256).max);
        vm.prank(owner);
        pay.registerAgent("inv2-agent", agent, LIMIT, uint64(block.timestamp + 365 days));
    }

    function partyAt(uint256 i) external view returns (address) {
        return parties[i];
    }

    function invoiceCount() external view returns (uint256) {
        return invoiceIds.length;
    }

    function invoiceIdAt(uint256 i) external view returns (bytes32) {
        return invoiceIds[i];
    }

    // ---------- ghost bookkeeping ----------

    function _markPaid(bytes32 id, address payer) internal {
        ghostPayerOf[id] = payer;
        ghostPayCountOf[id]++;
    }

    function _openInvoices(uint256 maxCount) internal view returns (bytes32[] memory open) {
        bytes32[] memory tmp = new bytes32[](maxCount);
        uint256 count = 0;
        for (uint256 i = 0; i < invoiceIds.length && count < maxCount; i++) {
            if (pay.statusOf(invoiceIds[i]) == AevumPayV2.Status.Open) {
                tmp[count] = invoiceIds[i];
                count++;
            }
        }
        open = new bytes32[](count);
        for (uint256 i = 0; i < count; i++) open[i] = tmp[i];
    }

    function _keyOf(address who) internal view returns (uint256) {
        for (uint256 i = 0; i < 3; i++) {
            if (parties[i] == who) return partyKeys[i];
        }
        return ownerKey;
    }

    function _buildConsents(bytes32[] memory ids, address[] memory payers, address skipDebtor)
        internal
        view
        returns (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures)
    {
        (address[] memory pp, int256[] memory nets,,) = pay.previewNet(ids, payers);
        bytes32 setHash = pay.netSetHash(ids, payers);
        uint256 debtorCount = 0;
        for (uint256 k = 0; k < pp.length; k++) {
            if (nets[k] < 0 && pp[k] != skipDebtor) debtorCount++;
        }
        consents = new AevumPayV2.NetConsent[](debtorCount);
        signatures = new bytes[](debtorCount);
        uint256 c = 0;
        for (uint256 k = 0; k < pp.length; k++) {
            if (nets[k] >= 0 || pp[k] == skipDebtor) continue;
            AevumPayV2.NetConsent memory consent = AevumPayV2.NetConsent({
                setHash: setHash, maxDebit: uint256(-nets[k]), expiry: block.timestamp + 1 days
            });
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(_keyOf(pp[k]), pay.netConsentDigest(consent));
            consents[c] = consent;
            signatures[c] = abi.encodePacked(r, s, v);
            c++;
        }
    }

    // ---------- handler actions ----------

    function createInvoice(uint256 seed, uint256 amount) external {
        amount = bound(amount, 1, 20e6);
        address creator = parties[seed % 3];
        vm.prank(creator);
        bytes32 id = pay.createInvoice(amount, "inv2", 0);
        invoiceIds.push(id);
        ghostCreatorOf[id] = creator;
        ghostAmountOf[id] = amount;
    }

    function payInvoice(uint256 idx, uint256 payerSeed) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        address payer = parties[payerSeed % 3];
        vm.prank(payer);
        try pay.pay(id, ghostAmountOf[id]) {
            _markPaid(id, payer);
        } catch {}
    }

    function payBatchTwo(uint256 payerSeed) external {
        bytes32[] memory open = _openInvoices(2);
        if (open.length < 2) return;
        address payer = parties[payerSeed % 3];
        vm.prank(payer);
        try pay.payBatch(open) {
            for (uint256 i = 0; i < open.length; i++) _markPaid(open[i], payer);
        } catch {}
    }

    function payAsAgent(uint256 idx) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        vm.prank(agent);
        try pay.payAsAgent(id, agent) {
            _markPaid(id, owner);
        } catch {}
    }

    function payBatchAsAgentTwo() external {
        bytes32[] memory open = _openInvoices(2);
        if (open.length < 2) return;
        vm.prank(agent);
        try pay.payBatchAsAgent(open, agent) {
            for (uint256 i = 0; i < open.length; i++) _markPaid(open[i], owner);
        } catch {}
    }

    function settleNetSmall(uint256 seed) external {
        bytes32[] memory open = _openInvoices(3);
        if (open.length < 2) return;
        address[] memory payers = new address[](open.length);
        for (uint256 i = 0; i < open.length; i++) {
            payers[i] = parties[(seed + i) % 3];
        }
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures) =
            _buildConsents(open, payers, address(0));
        try pay.settleNet(open, payers, consents, signatures) {
            for (uint256 i = 0; i < open.length; i++) _markPaid(open[i], payers[i]);
        } catch {}
    }

    function settleNetAsAgentSmall(uint256 seed) external {
        bytes32[] memory open = _openInvoices(3);
        if (open.length < 2) return;
        address[] memory payers = new address[](open.length);
        payers[0] = owner; // agent-funded entry
        for (uint256 i = 1; i < open.length; i++) {
            payers[i] = parties[(seed + i) % 3];
        }
        (AevumPayV2.NetConsent[] memory consents, bytes[] memory signatures) =
            _buildConsents(open, payers, owner);
        vm.prank(agent);
        try pay.settleNetAsAgent(open, payers, agent, consents, signatures) {
            for (uint256 i = 0; i < open.length; i++) _markPaid(open[i], payers[i]);
        } catch {}
    }

    function refundInvoice(uint256 idx) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        vm.prank(ghostCreatorOf[id]);
        try pay.refund(id) {} catch {}
    }

    function cancelInvoice(uint256 idx) external {
        if (invoiceIds.length == 0) return;
        bytes32 id = invoiceIds[idx % invoiceIds.length];
        vm.prank(ghostCreatorOf[id]);
        try pay.cancelInvoice(id) {} catch {}
    }

    function revokeAndReregister() external {
        vm.startPrank(owner);
        try pay.revokeAgent(agent) {} catch {}
        try pay.registerAgent("inv2-agent", agent, LIMIT, uint64(block.timestamp + 365 days)) {} catch {}
        vm.stopPrank();
    }

    function toggleAllowlist(uint256 seed) external {
        vm.startPrank(owner);
        try pay.setAgentAllowlistOnly(agent, seed % 2 == 0) {} catch {}
        try pay.setAgentPayee(agent, parties[seed % 3], seed % 3 != 0) {} catch {}
        vm.stopPrank();
    }
}
