// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayV3} from "../src/AevumPayV3.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice V3 additions: batch invoice creation, 128-invoice netting sets,
///         hierarchical sub-agent delegation, guardian kill-switch.
contract AevumPayV3Test is Test {
    MockUSD8 token;
    AevumPayV3 pay;

    address merchant = makeAddr("merchant");
    address owner;
    uint256 ownerKey;
    address agent = makeAddr("agent");
    address sub = makeAddr("sub");
    address sub2 = makeAddr("sub2");
    address guardian = makeAddr("guardian");
    address stranger = makeAddr("stranger");

    address[8] parties;
    uint256[8] partyKeys;

    uint256 constant PRICE = 5e6;
    uint256 constant LIMIT = 100e6;
    uint256 constant FUND = 1_000e6;

    function setUp() public {
        (owner, ownerKey) = makeAddrAndKey("owner");
        token = new MockUSD8();
        pay = new AevumPayV3(IERC20(address(token)));
        token.mint(owner, FUND);
        for (uint256 i = 0; i < 8; i++) {
            (parties[i], partyKeys[i]) = makeAddrAndKey(string(abi.encodePacked("party", i)));
            token.mint(parties[i], FUND);
        }
    }

    // ---------- helpers ----------

    function _invoice(address creator, uint256 amount) internal returns (bytes32 id) {
        vm.prank(creator);
        id = pay.createInvoice(amount, "v3 invoice", 0);
    }

    function _registerAgent() internal {
        vm.prank(owner);
        pay.registerAgent("helper-v3", agent, LIMIT, uint64(block.timestamp + 30 days));
        vm.prank(owner);
        token.approve(address(pay), type(uint256).max);
    }

    function _registerSub(uint256 subLimit) internal {
        vm.prank(owner);
        pay.registerSubAgent(agent, "sub-v3", sub, subLimit, uint64(block.timestamp + 30 days));
    }

    function _approveMax(address who) internal {
        vm.prank(who);
        token.approve(address(pay), type(uint256).max);
    }

    function _consent(uint256 pk, bytes32 setHash, uint256 maxDebit, uint256 expiry)
        internal
        view
        returns (AevumPayV3.NetConsent memory consent, bytes memory signature)
    {
        consent = AevumPayV3.NetConsent({setHash: setHash, maxDebit: maxDebit, expiry: expiry});
        bytes32 digest = pay.netConsentDigest(consent);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        signature = abi.encodePacked(r, s, v);
    }

    function _keyOf(address who) internal view returns (uint256) {
        for (uint256 i = 0; i < 8; i++) {
            if (parties[i] == who) return partyKeys[i];
        }
        if (who == owner) return ownerKey;
        revert("no key");
    }

    function _consentsFor(bytes32[] memory ids, address[] memory payers)
        internal
        view
        returns (AevumPayV3.NetConsent[] memory consents, bytes[] memory signatures)
    {
        (address[] memory ps, int256[] memory nets,,) = pay.previewNet(ids, payers);
        bytes32 setHash = pay.netSetHash(ids, payers);
        uint256 debtorCount = 0;
        for (uint256 k = 0; k < ps.length; k++) {
            if (nets[k] < 0) debtorCount++;
        }
        consents = new AevumPayV3.NetConsent[](debtorCount);
        signatures = new bytes[](debtorCount);
        uint256 c = 0;
        for (uint256 k = 0; k < ps.length; k++) {
            if (nets[k] < 0) {
                (consents[c], signatures[c]) =
                    _consent(_keyOf(ps[k]), setHash, uint256(-nets[k]), block.timestamp + 1 days);
                c++;
            }
        }
    }

    // ---------- batch creation ----------

    function test_batchCreate_creates128() public {
        uint256[] memory amounts = new uint256[](128);
        string[] memory memos = new string[](128);
        for (uint256 i = 0; i < 128; i++) {
            amounts[i] = 1e6 + i;
            memos[i] = "batch";
        }
        vm.prank(merchant);
        bytes32[] memory ids = pay.createInvoicesBatch(amounts, memos, 0);
        assertEq(ids.length, 128);
        for (uint256 i = 0; i < 128; i++) {
            AevumPayV3.Invoice memory inv = pay.invoiceOf(ids[i]);
            assertEq(inv.creator, merchant);
            assertEq(inv.amount, 1e6 + i);
            assertEq(uint256(inv.status), uint256(AevumPayV3.Status.Open));
            for (uint256 j = 0; j < i; j++) {
                assertTrue(ids[j] != ids[i], "duplicate id");
            }
        }
        // Batch-created invoices are payable through the normal path.
        token.mint(merchant, 0); // no-op, keeps balances explicit
        address buyer = parties[0];
        _approveMax(buyer);
        vm.prank(buyer);
        pay.pay(ids[0], 1e6);
        assertTrue(pay.isPaid(ids[0]));
    }

    function test_batchCreate_guards() public {
        uint256[] memory empty = new uint256[](0);
        string[] memory emptyM = new string[](0);
        vm.expectRevert(AevumPayV3.EmptyBatch.selector);
        pay.createInvoicesBatch(empty, emptyM, 0);

        uint256[] memory tooMany = new uint256[](129);
        string[] memory tooManyM = new string[](129);
        for (uint256 i = 0; i < 129; i++) {
            tooMany[i] = 1;
            tooManyM[i] = "x";
        }
        vm.expectRevert(AevumPayV3.BatchTooLarge.selector);
        pay.createInvoicesBatch(tooMany, tooManyM, 0);

        uint256[] memory two = new uint256[](2);
        two[0] = 1e6;
        two[1] = 2e6;
        string[] memory oneM = new string[](1);
        oneM[0] = "x";
        vm.expectRevert(AevumPayV3.LengthMismatch.selector);
        pay.createInvoicesBatch(two, oneM, 0);

        // Zero amount anywhere reverts the whole batch atomically.
        string[] memory twoM = new string[](2);
        twoM[0] = "x";
        twoM[1] = "x";
        two[1] = 0;
        vm.prank(merchant);
        vm.expectRevert(AevumPayV3.ZeroAmount.selector);
        pay.createInvoicesBatch(two, twoM, 0);
        // Nothing was created: the first invoice id of merchant must not exist.
        bytes32 wouldBe = keccak256(abi.encodePacked(merchant, uint256(0)));
        assertEq(pay.invoiceOf(wouldBe).creator, address(0));
    }

    function test_batchCreate_gasCheaperThanSingles() public {
        uint256 n = 32;
        uint256[] memory amounts = new uint256[](n);
        string[] memory memos = new string[](n);
        for (uint256 i = 0; i < n; i++) {
            amounts[i] = 1e6;
            memos[i] = "g";
        }
        vm.prank(merchant);
        uint256 g0 = gasleft();
        pay.createInvoicesBatch(amounts, memos, 0);
        uint256 batchGas = g0 - gasleft();

        uint256 singlesGas = 0;
        for (uint256 i = 0; i < n; i++) {
            vm.prank(parties[1]);
            uint256 s0 = gasleft();
            pay.createInvoice(1e6, "g", 0);
            singlesGas += s0 - gasleft();
        }
        assertLt(batchGas, singlesGas, "batch must beat 32 singles");
    }

    // ---------- 128-invoice netting ----------

    function _ring128() internal returns (bytes32[] memory ids, address[] memory payers) {
        ids = new bytes32[](128);
        payers = new address[](128);
        // 16 rounds of an 8-party ring; amounts vary per round so nets are nonzero.
        for (uint256 round = 0; round < 16; round++) {
            uint256[] memory amounts = new uint256[](8);
            string[] memory memos = new string[](8);
            for (uint256 i = 0; i < 8; i++) {
                amounts[i] = (round + 1) * 1e6 + i * 1000;
                memos[i] = "ring";
            }
            // Each party batch-creates one invoice per round (its own ring slot).
            for (uint256 i = 0; i < 8; i++) {
                uint256[] memory one = new uint256[](1);
                string[] memory oneM = new string[](1);
                one[0] = amounts[i];
                oneM[0] = "ring";
                vm.prank(parties[i]);
                bytes32[] memory got = pay.createInvoicesBatch(one, oneM, 0);
                ids[round * 8 + i] = got[0];
                payers[round * 8 + i] = parties[(i + 1) % 8];
            }
        }
    }

    function test_settleNet_128Set() public {
        (bytes32[] memory ids, address[] memory payers) = _ring128();
        for (uint256 i = 0; i < 8; i++) _approveMax(parties[i]);

        (address[] memory ps, int256[] memory nets, uint256 gross, uint256 netMoved) =
            pay.previewNet(ids, payers);
        assertEq(ps.length, 8);
        // Ring with per-slot offsets: each party's net = own amount - next party's amount
        // summed over rounds = -(1000 * 16) for slots 0..6 and +7000*16 for slot 7... exact:
        int256 sum = 0;
        for (uint256 k = 0; k < nets.length; k++) sum += nets[k];
        assertEq(sum, 0);
        assertGt(gross, 0);
        assertGt(netMoved, 0);

        uint256[8] memory before;
        for (uint256 i = 0; i < 8; i++) before[i] = token.balanceOf(parties[i]);

        (AevumPayV3.NetConsent[] memory consents, bytes[] memory signatures) = _consentsFor(ids, payers);
        vm.expectEmit(true, false, false, true, address(pay));
        emit AevumPayV3.NetSettled(pay.netSetHash(ids, payers), gross, netMoved, 128);
        pay.settleNet(ids, payers, consents, signatures);

        for (uint256 i = 0; i < 128; i++) assertTrue(pay.isPaid(ids[i]));
        assertEq(token.balanceOf(address(pay)), 0);
        // Balance deltas equal preview nets exactly.
        for (uint256 k = 0; k < ps.length; k++) {
            int256 delta = int256(token.balanceOf(ps[k])) - int256(before[_partyIndex(ps[k])]);
            assertEq(delta, nets[k]);
        }
    }

    function _partyIndex(address who) internal view returns (uint256) {
        for (uint256 i = 0; i < 8; i++) {
            if (parties[i] == who) return i;
        }
        revert("not a party");
    }

    function test_settleNet_129Reverts() public {
        (bytes32[] memory ids128, address[] memory payers128) = _ring128();
        bytes32 extra = _invoice(parties[0], 1e6);
        bytes32[] memory ids = new bytes32[](129);
        address[] memory payers = new address[](129);
        for (uint256 i = 0; i < 128; i++) {
            ids[i] = ids128[i];
            payers[i] = payers128[i];
        }
        ids[128] = extra;
        payers[128] = parties[1];
        AevumPayV3.NetConsent[] memory consents = new AevumPayV3.NetConsent[](0);
        bytes[] memory signatures = new bytes[](0);
        vm.expectRevert(AevumPayV3.NetSetTooLarge.selector);
        pay.settleNet(ids, payers, consents, signatures);
    }

    // ---------- sub-agent delegation ----------

    function test_sub_registerByOwnerAndByParent() public {
        _registerAgent();
        _registerSub(40e6);
        assertEq(pay.parentOf(sub), agent);
        assertEq(pay.depthOf(sub), 1);
        assertEq(pay.agentOf(sub).owner, owner);
        assertTrue(pay.isAgentActive(sub));

        // The parent agent itself can delegate further.
        vm.prank(agent);
        pay.registerSubAgent(agent, "sub2-v3", sub2, 10e6, uint64(block.timestamp + 30 days));
        assertEq(pay.parentOf(sub2), agent);

        // A stranger cannot.
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.NotAgentOwner.selector, stranger, agent));
        pay.registerSubAgent(agent, "evil", makeAddr("evil"), 1e6, uint64(block.timestamp + 30 days));
    }

    function test_sub_limitAndExpiryCaps() public {
        _registerAgent();
        // Sub limit above parent's remaining reverts.
        vm.prank(owner);
        vm.expectRevert(AevumPayV3.SubLimitExceedsParent.selector);
        pay.registerSubAgent(agent, "big", sub, LIMIT + 1, uint64(block.timestamp + 30 days));
        // Sub expiry beyond parent's reverts.
        vm.prank(owner);
        vm.expectRevert(AevumPayV3.SubExpiryExceedsParent.selector);
        pay.registerSubAgent(agent, "long", sub, 1e6, uint64(block.timestamp + 31 days));
        // After the parent spends 70, a 40 sub no longer fits the remaining 30.
        bytes32 id = _invoice(merchant, 70e6);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        vm.prank(owner);
        vm.expectRevert(AevumPayV3.SubLimitExceedsParent.selector);
        pay.registerSubAgent(agent, "late", sub, 40e6, uint64(block.timestamp + 30 days));
        // A 30 sub fits exactly.
        _registerSub(30e6);
        assertEq(pay.chainRemaining(sub), 30e6);
    }

    function test_sub_paymentDebitsWholeChain() public {
        _registerAgent();
        _registerSub(40e6);
        bytes32 id = _invoice(merchant, PRICE);
        uint256 merchantBefore = token.balanceOf(merchant);
        vm.prank(sub);
        pay.payAsAgent(id, sub);
        assertEq(token.balanceOf(merchant), merchantBefore + PRICE);
        assertEq(pay.spentOf(sub), PRICE);
        assertEq(pay.spentOf(agent), PRICE); // parent debited too
        assertEq(pay.chainRemaining(sub), 40e6 - PRICE);
        assertEq(pay.chainRemaining(agent), LIMIT - PRICE);
    }

    function test_sub_dynamicParentExhaustion() public {
        _registerAgent();
        _registerSub(40e6);
        // Parent spends 95 of its 100; sub still has 40 of its own limit but only
        // 5 of chain budget remains.
        bytes32 id1 = _invoice(merchant, 95e6);
        vm.prank(agent);
        pay.payAsAgent(id1, agent);
        bytes32 id2 = _invoice(merchant, 10e6);
        vm.prank(sub);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPayV3.SpendLimitExceeded.selector, agent, 95e6, LIMIT, 10e6)
        );
        pay.payAsAgent(id2, sub);
        // A 5 payment fits the chain budget exactly.
        bytes32 id3 = _invoice(merchant, 5e6);
        vm.prank(sub);
        pay.payAsAgent(id3, sub);
        assertEq(pay.spentOf(agent), LIMIT);
        assertEq(pay.chainRemaining(sub), 0);
    }

    function test_sub_parentRevokeCascades() public {
        _registerAgent();
        _registerSub(40e6);
        vm.prank(owner);
        pay.revokeAgent(agent);
        assertFalse(pay.isAgentActive(sub));
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(sub);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.AgentIsRevoked.selector, agent));
        pay.payAsAgent(id, sub);
    }

    function test_sub_parentCanRevokeSub() public {
        _registerAgent();
        _registerSub(40e6);
        vm.prank(agent);
        pay.revokeAgent(sub);
        assertFalse(pay.isAgentActive(sub));
        assertTrue(pay.isAgentActive(agent)); // parent unaffected
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        pay.payAsAgent(id, agent); // parent still pays fine
    }

    function test_sub_depthCapAndGrandchildDebits() public {
        _registerAgent();
        address[5] memory chain;
        chain[0] = agent;
        for (uint256 d = 1; d <= 4; d++) {
            chain[d] = makeAddr(string(abi.encodePacked("depth", d)));
            vm.prank(owner);
            pay.registerSubAgent(
                chain[d - 1],
                string(abi.encodePacked("depth-", d)),
                chain[d],
                90e6,
                uint64(block.timestamp + 30 days)
            );
            assertEq(pay.depthOf(chain[d]), d);
        }
        // Depth 5 exceeds the cap.
        vm.prank(owner);
        vm.expectRevert(AevumPayV3.MaxDepthExceeded.selector);
        pay.registerSubAgent(chain[4], "depth-5", makeAddr("depth5"), 1e6, uint64(block.timestamp + 30 days));

        // The deepest agent pays; every ancestor is debited.
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(chain[4]);
        pay.payAsAgent(id, chain[4]);
        for (uint256 d = 0; d <= 4; d++) {
            assertEq(pay.spentOf(chain[d]), PRICE);
        }
    }

    function test_sub_batchAndNettingDebitChain() public {
        _registerAgent();
        _registerSub(60e6);
        // Batch as sub: gross debits the chain.
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = _invoice(merchant, 10e6);
        ids[1] = _invoice(merchant, 15e6);
        vm.prank(sub);
        pay.payBatchAsAgent(ids, sub);
        assertEq(pay.spentOf(sub), 25e6);
        assertEq(pay.spentOf(agent), 25e6);

        // Netting as sub: owner-funded entries debit gross on the chain.
        bytes32[] memory nids = new bytes32[](2);
        address[] memory payers = new address[](2);
        nids[0] = _invoice(parties[0], 8e6); // owner pays party0 8
        payers[0] = owner;
        nids[1] = _invoice(owner, 3e6); // party0 pays owner 3
        payers[1] = parties[0];
        _approveMax(parties[0]);
        // party0 is a net creditor (+5), owner is the only net debtor and is the
        // agent owner (skipDebtor), so no consents are consumed.
        AevumPayV3.NetConsent[] memory consents = new AevumPayV3.NetConsent[](0);
        bytes[] memory signatures = new bytes[](0);
        vm.prank(sub);
        pay.settleNetAsAgent(nids, payers, sub, consents, signatures);
        assertEq(pay.spentOf(sub), 25e6 + 8e6); // gross 8, not net 5
        assertEq(pay.spentOf(agent), 25e6 + 8e6);
        assertEq(token.balanceOf(parties[0]), FUND + 5e6);
        assertEq(token.balanceOf(address(pay)), 0);
    }

    // ---------- guardian kill-switch ----------

    function test_guardian_killSwitch() public {
        _registerAgent();
        vm.prank(owner);
        pay.setAgentGuardian(agent, guardian);
        assertEq(pay.guardianOf(agent), guardian);

        vm.expectEmit(true, true, false, true, address(pay));
        emit AevumPayV3.GuardianKillSwitch(agent, guardian);
        vm.prank(guardian);
        pay.revokeAgent(agent);

        assertFalse(pay.isAgentActive(agent));
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.AgentIsRevoked.selector, agent));
        pay.payAsAgent(id, agent);
    }

    function test_guardian_killsSubtree() public {
        _registerAgent();
        _registerSub(40e6);
        vm.prank(owner);
        pay.setAgentGuardian(agent, guardian);
        vm.prank(guardian);
        pay.revokeAgent(agent);
        assertFalse(pay.isAgentActive(sub));
        bytes32 id = _invoice(merchant, PRICE);
        vm.prank(sub);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.AgentIsRevoked.selector, agent));
        pay.payAsAgent(id, sub);
    }

    function test_guardian_cannotSpendOrGovern() public {
        _registerAgent();
        vm.prank(owner);
        pay.setAgentGuardian(agent, guardian);
        bytes32 id = _invoice(merchant, PRICE);
        // Guardian cannot pay as the agent (only the agent key can).
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.NotAgentOwner.selector, guardian, agent));
        pay.payAsAgent(id, agent);
        // Guardian cannot change allowlists or register subs.
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.NotAgentOwner.selector, guardian, agent));
        pay.setAgentPayee(agent, merchant, true);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.NotAgentOwner.selector, guardian, agent));
        pay.registerSubAgent(agent, "g-sub", sub, 1e6, uint64(block.timestamp + 30 days));
        // Guardian cannot revoke an agent it does not guard.
        vm.prank(owner);
        pay.registerAgent("other", sub2, 10e6, uint64(block.timestamp + 30 days));
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.NotAgentOwner.selector, guardian, sub2));
        pay.revokeAgent(sub2);
    }

    function test_guardian_onlyOwnerSetsAndClearingWorks() public {
        _registerAgent();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.NotAgentOwner.selector, stranger, agent));
        pay.setAgentGuardian(agent, guardian);

        vm.prank(owner);
        pay.setAgentGuardian(agent, guardian);
        vm.prank(owner);
        pay.setAgentGuardian(agent, address(0)); // clear
        assertEq(pay.guardianOf(agent), address(0));
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(AevumPayV3.NotAgentOwner.selector, guardian, agent));
        pay.revokeAgent(agent);
        assertTrue(pay.isAgentActive(agent));
    }

    function test_v3_v2ParityBasics() public {
        // Plain pay + agent pay still behave exactly like v2.
        bytes32 id = _invoice(merchant, PRICE);
        _approveMax(parties[0]);
        vm.prank(parties[0]);
        pay.pay(id, PRICE);
        assertTrue(pay.isPaid(id));

        _registerAgent();
        bytes32 id2 = _invoice(merchant, PRICE);
        vm.prank(agent);
        pay.payAsAgent(id2, agent);
        assertEq(pay.spentOf(agent), PRICE);
        assertEq(pay.depthOf(agent), 0);
        assertEq(pay.parentOf(agent), address(0));
    }
}
