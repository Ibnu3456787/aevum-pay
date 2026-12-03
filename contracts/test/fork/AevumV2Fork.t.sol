// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayV2} from "../../src/AevumPayV2.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8V2 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs AevumPayV2 against the REAL tUSD8 on a local fork of Aevum testnet.
///         No funds needed: `deal` writes balances into the fork only.
///         Run with: forge test --match-path 'test/fork/AevumV2Fork.t.sol' --fork-url https://rpc-test.qday.info
contract AevumV2ForkTest is Test {
    ITUSD8V2 constant TUSD8 = ITUSD8V2(0x456569838f1d43009A91ebA4263147Afd7233483);

    function _consent(AevumPayV2 pay, uint256 pk, bytes32 setHash, uint256 maxDebit, uint256 expiry)
        internal
        view
        returns (AevumPayV2.NetConsent memory consent, bytes memory signature)
    {
        consent = AevumPayV2.NetConsent({setHash: setHash, maxDebit: maxDebit, expiry: expiry});
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, pay.netConsentDigest(consent));
        signature = abi.encodePacked(r, s, v);
    }

    function test_realTusd8_v2NettingCycleMovesZero() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        address a = makeAddr("forkA");
        address b = makeAddr("forkB");
        address c = makeAddr("forkC");
        AevumPayV2 pay = new AevumPayV2(TUSD8);
        deal(address(TUSD8), a, 100e6);
        deal(address(TUSD8), b, 100e6);
        deal(address(TUSD8), c, 100e6);

        bytes32[] memory ids = new bytes32[](3);
        address[] memory payers = new address[](3);
        vm.prank(a);
        ids[0] = pay.createInvoice(10e6, "cycle a", 0);
        payers[0] = b;
        vm.prank(b);
        ids[1] = pay.createInvoice(10e6, "cycle b", 0);
        payers[1] = c;
        vm.prank(c);
        ids[2] = pay.createInvoice(10e6, "cycle c", 0);
        payers[2] = a;

        // Perfect cycle on the real token: no approvals, no consents, no movement.
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory signatures = new bytes[](0);
        pay.settleNet(ids, payers, consents, signatures);

        assertEq(TUSD8.balanceOf(a), 100e6);
        assertEq(TUSD8.balanceOf(b), 100e6);
        assertEq(TUSD8.balanceOf(c), 100e6);
        assertEq(TUSD8.balanceOf(address(pay)), 0);
        assertTrue(pay.isPaid(ids[0]) && pay.isPaid(ids[1]) && pay.isPaid(ids[2]));
    }

    function test_realTusd8_v2BilateralNettingMovesExactNet() public {
        (address a,) = makeAddrAndKey("forkA");
        (address b, uint256 keyB) = makeAddrAndKey("forkB");
        AevumPayV2 pay = new AevumPayV2(TUSD8);
        deal(address(TUSD8), a, 100e6);
        deal(address(TUSD8), b, 100e6);

        bytes32[] memory ids = new bytes32[](2);
        address[] memory payers = new address[](2);
        vm.prank(a);
        ids[0] = pay.createInvoice(10e6, "net a", 0);
        payers[0] = b;
        vm.prank(b);
        ids[1] = pay.createInvoice(4e6, "net b", 0);
        payers[1] = a;

        vm.prank(b);
        TUSD8.approve(address(pay), type(uint256).max);
        bytes32 setHash = pay.netSetHash(ids, payers);
        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](1);
        bytes[] memory signatures = new bytes[](1);
        (consents[0], signatures[0]) = _consent(pay, keyB, setHash, 6e6, block.timestamp + 1 days);
        pay.settleNet(ids, payers, consents, signatures);

        assertEq(TUSD8.balanceOf(a), 106e6);
        assertEq(TUSD8.balanceOf(b), 94e6);
        assertEq(TUSD8.balanceOf(address(pay)), 0);
    }

    function test_realTusd8_v2GaslessPay() public {
        address merchant = makeAddr("forkMerchant");
        (address buyer, uint256 buyerKey) = makeAddrAndKey("forkBuyer");
        AevumPayV2 pay = new AevumPayV2(TUSD8);
        deal(address(TUSD8), buyer, 10e6);

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(5e6, "fork v2 gasless", 0);

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(pay),
            value: 5e6,
            validAfter: 0,
            validBefore: deadline,
            nonce: pay.authorizationNonce(invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, buyerKey, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("forkRelayer"));
        pay.payWithAuthorization(invoiceId, buyer, 0, deadline, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), 5e6);
        assertEq(TUSD8.balanceOf(buyer), 5e6);
        assertTrue(pay.isPaid(invoiceId));
        assertTrue(TUSD8.authorizationState(buyer, pay.authorizationNonce(invoiceId)));
    }

    function test_realTusd8_v2AgentNetting() public {
        address owner = makeAddr("forkOwner");
        address agent = makeAddr("forkAgent");
        (address m1,) = makeAddrAndKey("forkM1");
        (address x,) = makeAddrAndKey("forkX");
        AevumPayV2 pay = new AevumPayV2(TUSD8);
        deal(address(TUSD8), owner, 100e6);
        deal(address(TUSD8), m1, 100e6);
        deal(address(TUSD8), x, 100e6);

        vm.prank(owner);
        pay.registerAgent("fork-v2-agent", agent, 50e6, uint64(block.timestamp + 30 days));
        vm.prank(owner);
        TUSD8.approve(address(pay), type(uint256).max);

        // Nets: M1 +3, owner -6, X +3; spent must grow by the 10 gross.
        bytes32[] memory ids = new bytes32[](3);
        address[] memory payers = new address[](3);
        vm.prank(m1);
        ids[0] = pay.createInvoice(10e6, "agent net 1", 0);
        payers[0] = owner;
        vm.prank(owner);
        ids[1] = pay.createInvoice(4e6, "agent net 2", 0);
        payers[1] = x;
        vm.prank(x);
        ids[2] = pay.createInvoice(7e6, "agent net 3", 0);
        payers[2] = m1;

        AevumPayV2.NetConsent[] memory consents = new AevumPayV2.NetConsent[](0);
        bytes[] memory signatures = new bytes[](0);
        vm.prank(agent);
        pay.settleNetAsAgent(ids, payers, agent, consents, signatures);

        assertEq(pay.spentOf(agent), 10e6);
        assertEq(TUSD8.balanceOf(owner), 94e6);
        assertEq(TUSD8.balanceOf(m1), 103e6);
        assertEq(TUSD8.balanceOf(x), 103e6);
        assertEq(TUSD8.balanceOf(address(pay)), 0);
    }

    function test_realTusd8_v2BatchNameAndAttestation() public {
        address merchant = makeAddr("forkMerchant2");
        address buyer = makeAddr("forkBuyer2");
        AevumPayV2 pay = new AevumPayV2(TUSD8);
        deal(address(TUSD8), buyer, 100e6);

        vm.prank(merchant);
        pay.registerName("fork-toko");
        assertEq(pay.merchantOfName("fork-toko"), merchant);
        assertEq(pay.nameOf(merchant), "fork-toko");

        vm.startPrank(merchant);
        bytes32 id1 = pay.createInvoice(5e6, "batch 1", 0);
        bytes32 id2 = pay.createInvoice(3e6, "batch 2", 0);
        pay.anchorAttestation(id1, keccak256("fork-pq-attestation"));
        vm.stopPrank();
        assertEq(pay.invoiceOf(id1).pqAttestationHash, keccak256("fork-pq-attestation"));

        bytes32[] memory ids = new bytes32[](2);
        ids[0] = id1;
        ids[1] = id2;
        vm.startPrank(buyer);
        TUSD8.approve(address(pay), 8e6);
        pay.payBatch(ids);
        vm.stopPrank();
        assertEq(TUSD8.balanceOf(merchant), 8e6);
        assertEq(TUSD8.balanceOf(address(pay)), 0);
    }
}
