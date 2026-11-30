// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPay} from "../../src/AevumPay.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs AevumPay against the REAL tUSD8 on a local fork of Aevum testnet.
///         No funds needed: `deal` writes balances into the fork only.
///         Run with: forge test --match-path 'test/fork/*' --fork-url aevum
contract AevumForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    function test_realTusd8_domain() public view {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        bytes32 expected = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("tUSD8"),
                keccak256("2"),
                uint256(44005),
                address(TUSD8)
            )
        );
        assertEq(TUSD8.DOMAIN_SEPARATOR(), expected);
    }

    function test_realTusd8_humanPayWithAuthorization_endToEnd() public {
        address merchant = makeAddr("merchant");
        (address buyer, uint256 key) = makeAddrAndKey("buyer");
        AevumPay pay = new AevumPay(TUSD8);
        deal(address(TUSD8), buyer, 10e6);

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(5e6, "fork invoice", 0);

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(pay),
            value: 5e6,
            validAfter: 0,
            validBefore: deadline,
            nonce: pay.authorizationNonce(invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, key, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("relayer"));
        pay.payWithAuthorization(invoiceId, buyer, 0, deadline, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), 5e6);
        assertEq(TUSD8.balanceOf(buyer), 5e6);
        assertTrue(pay.isPaid(invoiceId));
        assertTrue(TUSD8.authorizationState(buyer, pay.authorizationNonce(invoiceId)));
    }

    function test_realTusd8_humanApproveAndPay() public {
        address merchant = makeAddr("merchant");
        address buyer = makeAddr("buyer");
        AevumPay pay = new AevumPay(TUSD8);
        deal(address(TUSD8), buyer, 10e6);

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(3e6, "fork invoice 2", 0);

        vm.startPrank(buyer);
        TUSD8.approve(address(pay), 3e6);
        pay.pay(invoiceId, 3e6);
        vm.stopPrank();

        assertEq(TUSD8.balanceOf(merchant), 3e6);
        assertTrue(pay.isPaid(invoiceId));
    }

    function test_realTusd8_agentPaysViaAuthorization_endToEnd() public {
        address merchant = makeAddr("merchant");
        (address owner, uint256 ownerKey) = makeAddrAndKey("owner");
        address agent = makeAddr("agent");
        AevumPay pay = new AevumPay(TUSD8);
        deal(address(TUSD8), owner, 50e6);

        vm.prank(owner);
        pay.registerAgent("fork-agent", agent, 20e6, uint64(block.timestamp + 30 days));

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(5e6, "agent fork invoice", 0);

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: owner,
            to: address(pay),
            value: 5e6,
            validAfter: 0,
            validBefore: deadline,
            nonce: pay.authorizationNonce(invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, ownerKey, TUSD8.DOMAIN_SEPARATOR(), a);

        // The agent's relayer submits; the owner never sends a transaction.
        vm.prank(makeAddr("relayer"));
        pay.payAsAgentWithAuthorization(invoiceId, agent, owner, 0, deadline, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), 5e6);
        assertEq(TUSD8.balanceOf(owner), 45e6);
        assertEq(pay.spentOf(agent), 5e6);
        assertTrue(pay.isPaid(invoiceId));
    }

    function test_realTusd8_agentPaysViaApprove_endToEnd() public {
        address merchant = makeAddr("merchant");
        address owner = makeAddr("owner");
        address agent = makeAddr("agent");
        AevumPay pay = new AevumPay(TUSD8);
        deal(address(TUSD8), owner, 50e6);

        vm.prank(owner);
        pay.registerAgent("fork-agent-2", agent, 20e6, uint64(block.timestamp + 30 days));

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(7e6, "agent approve invoice", 0);

        vm.prank(owner);
        TUSD8.approve(address(pay), 20e6);

        vm.prank(agent);
        pay.payAsAgent(invoiceId, agent);

        assertEq(TUSD8.balanceOf(merchant), 7e6);
        assertEq(pay.spentOf(agent), 7e6);
        assertTrue(pay.isPaid(invoiceId));
    }

    function test_realTusd8_refund_endToEnd() public {
        address merchant = makeAddr("merchant");
        address buyer = makeAddr("buyer");
        AevumPay pay = new AevumPay(TUSD8);
        deal(address(TUSD8), buyer, 10e6);

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(4e6, "refundable", 0);

        vm.startPrank(buyer);
        TUSD8.approve(address(pay), 4e6);
        pay.pay(invoiceId, 4e6);
        vm.stopPrank();

        vm.startPrank(merchant);
        TUSD8.approve(address(pay), 4e6);
        pay.refund(invoiceId);
        vm.stopPrank();

        assertEq(TUSD8.balanceOf(buyer), 10e6);
        assertEq(uint8(pay.statusOf(invoiceId)), uint8(AevumPay.Status.Refunded));
    }
}
