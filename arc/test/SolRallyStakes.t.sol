// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SolRallyStakes} from "../contracts/SolRallyStakes.sol";

interface Vm {
    function prank(address sender) external;
    function expectRevert(bytes calldata reason) external;
}

contract MockUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract SolRallyStakesTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant ROOM = bytes32("SOLRALLYABCDE");
    uint256 private constant STAKE = 1_000_000;
    address private constant FIRST = address(1);
    address private constant SECOND = address(2);
    address private constant THIRD = address(3);
    address private constant FREE = address(4);
    MockUSDC private usdc;
    SolRallyStakes private stakes;

    function setUp() public {
        usdc = new MockUSDC();
        stakes = new SolRallyStakes(address(usdc));
        stakes.openRoom(ROOM, STAKE, 4);
        pay(FIRST);
        pay(SECOND);
        pay(THIRD);
    }

    function pay(address player) private {
        usdc.mint(player, STAKE);
        vm.prank(player);
        usdc.approve(address(stakes), STAKE);
        vm.prank(player);
        stakes.joinStaked(ROOM);
    }

    function testPaysExactThreePlaceSplitAndCannotSettleTwice() public {
        stakes.settle(ROOM, [FIRST, SECOND, THIRD]);
        require(usdc.balanceOf(FIRST) == 1_500_000, "first payout");
        require(usdc.balanceOf(SECOND) == 900_000, "second payout");
        require(usdc.balanceOf(THIRD) == 600_000, "third payout");
        require(usdc.balanceOf(FREE) == 0, "free payout");
        require(usdc.balanceOf(address(stakes)) == 0, "escrow dust");
        vm.expectRevert(bytes("room closed"));
        stakes.settle(ROOM, [FIRST, SECOND, THIRD]);
    }

    function testRejectsFreeDuplicateAndMissingWinners() public {
        vm.expectRevert(bytes("winner not staked"));
        stakes.settle(ROOM, [FREE, FIRST, SECOND]);
        vm.expectRevert(bytes("duplicate winner"));
        stakes.settle(ROOM, [FIRST, FIRST, THIRD]);
        vm.expectRevert(bytes("need 3 winners"));
        stakes.settle(ROOM, [FIRST, SECOND, address(0)]);
        require(usdc.balanceOf(address(stakes)) == 3 * STAKE, "pot changed");
    }

    function testCancelRefundsAllAndClosesRoom() public {
        stakes.cancelRoom(ROOM);
        require(usdc.balanceOf(FIRST) == STAKE, "first refund");
        require(usdc.balanceOf(SECOND) == STAKE, "second refund");
        require(usdc.balanceOf(THIRD) == STAKE, "third refund");
        require(usdc.balanceOf(address(stakes)) == 0, "refund dust");
        require(!stakes.hasPaid(ROOM, FIRST), "paid state");
        vm.expectRevert(bytes("room closed"));
        stakes.cancelRoom(ROOM);
        vm.expectRevert(bytes("room closed"));
        stakes.joinStaked(ROOM);
        vm.expectRevert(bytes("room closed"));
        stakes.settle(ROOM, [FIRST, SECOND, THIRD]);
    }

    function testOnlyOperatorCanOpenSettleOrCancel() public {
        vm.expectRevert(bytes("not operator"));
        vm.prank(FREE);
        stakes.openRoom(bytes32("OTHER"), STAKE, 4);
        vm.expectRevert(bytes("not operator"));
        vm.prank(FREE);
        stakes.settle(ROOM, [FIRST, SECOND, THIRD]);
        vm.expectRevert(bytes("not operator"));
        vm.prank(FREE);
        stakes.cancelRoom(ROOM);
    }

    function testNoDuplicateSeatAndCapacityEnforced() public {
        vm.expectRevert(bytes("already paid"));
        vm.prank(FIRST);
        stakes.joinStaked(ROOM);
        pay(address(5));
        vm.expectRevert(bytes("room full"));
        vm.prank(address(6));
        stakes.joinStaked(ROOM);
    }
}
