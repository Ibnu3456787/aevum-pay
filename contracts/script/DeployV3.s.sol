// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayV3} from "../src/AevumPayV3.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Deploys AevumPayV3 (companion to deployed v1 + v2; both stay untouched).
///   - Aevum testnet (44005) and `make fork` (440050): uses the real tUSD8.
///   - `make anvil` (chain 31337) only: deploys MockUSD8 first and mints 1,000 to the deployer.
///   - Anywhere else it stops, rather than deploy a token anyone can mint.
///
///   forge script script/DeployV3.s.sol --rpc-url aevum --broadcast --legacy --account deployer
contract DeployV3 is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant ANVIL_CHAIN = 31337;
    uint256 constant FORK_CHAIN = 440050;
    /// anvil's default accounts come from this public mnemonic.
    string constant ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

    function run() external returns (AevumPayV3 pay, address token) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        bool local = block.chainid == ANVIL_CHAIN || block.chainid == FORK_CHAIN;
        require(local || !isAnvilAccount(deployer), "Deployer is a public anvil account. Use your own key.");

        if (AEVUM_TUSD8.code.length > 0) {
            token = AEVUM_TUSD8;
        } else {
            require(
                block.chainid == ANVIL_CHAIN,
                "tUSD8 not found on this chain. Check the RPC (Aevum testnet is 44005)."
            );
            MockUSD8 mock = new MockUSD8();
            mock.mint(deployer, 1_000e6);
            token = address(mock);
        }
        pay = new AevumPayV3(IERC20(token));
        vm.stopBroadcast();

        console.log("chainId  ", block.chainid);
        console.log("token    ", token);
        console.log("AevumPayV3", address(pay));
    }

    function isAnvilAccount(address a) internal pure returns (bool) {
        for (uint32 i = 0; i < 10; i++) {
            if (vm.addr(vm.deriveKey(ANVIL_MNEMONIC, i)) == a) return true;
        }
        return false;
    }
}
