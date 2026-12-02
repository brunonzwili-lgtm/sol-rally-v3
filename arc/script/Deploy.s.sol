// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {SolRallyStakes} from "../contracts/SolRallyStakes.sol";

/// @notice Deploy the USDC room-stake escrow on Arc.
/// @dev USDC is the same ERC-20 interface address on Arc testnet and mainnet.
///
///   export PRIVATE_KEY=0x...
///   export USDC_ADDRESS=0x3600000000000000000000000000000000000000
///   arc-forge script script/Deploy.s.sol \
///     --rpc-url https://rpc.testnet.arc.io \
///     --private-key "$PRIVATE_KEY" \
///     --broadcast
contract Deploy is Script {
    function run() external returns (SolRallyStakes stakes) {
        address usdc = vm.envAddress("USDC_ADDRESS");
        vm.startBroadcast();
        stakes = new SolRallyStakes(usdc);
        vm.stopBroadcast();
        console.log("SolRallyStakes", address(stakes));
        console.log("USDC", usdc);
    }
}
