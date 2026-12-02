// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Sol Rally USDC room stakes
/// @notice Holds staked multiplayer entry fees on Arc and pays the top three
///         staked finishers 50% / 30% / 20%. Free entrants never pay or receive.
/// @dev The room server is the trusted settle/refund operator for this MVP.
///      USDC is the Arc native asset, exposed through the ERC-20 interface at
///      0x3600000000000000000000000000000000000000 (6 decimals).
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract SolRallyStakes {
    IERC20 public immutable usdc;
    address public owner;
    address public operator;

    uint256 public constant BPS = 10_000;
    uint16[3] public payoutBps = [5_000, 3_000, 2_000];

    struct Room {
        uint256 stake;
        uint8 maxSeats;
        uint8 stakedSeats;
        bool opened;
        bool settled;
        bool cancelled;
        address[] players;
        mapping(address => bool) paid;
    }

    mapping(bytes32 => Room) private rooms;

    event OwnershipTransferred(address indexed from, address indexed to);
    event OperatorChanged(address indexed operator);
    event RoomOpened(bytes32 indexed roomId, uint256 stake, uint8 maxSeats);
    event SeatPaid(bytes32 indexed roomId, address indexed player, uint256 amount);
    event Settled(bytes32 indexed roomId, address[3] winners, uint256 pot);
    event Refunded(bytes32 indexed roomId, address indexed player, uint256 amount);

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    modifier onlyOperator() {
        require(msg.sender == owner || msg.sender == operator, "not operator");
        _;
    }

    constructor(address usdcAddress) {
        require(usdcAddress != address(0), "usdc=0");
        usdc = IERC20(usdcAddress);
        owner = msg.sender;
        operator = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        emit OperatorChanged(msg.sender);
    }

    function transferOwnership(address next) external onlyOwner {
        require(next != address(0), "owner=0");
        emit OwnershipTransferred(owner, next);
        owner = next;
    }

    function setOperator(address next) external onlyOwner {
        operator = next;
        emit OperatorChanged(next);
    }

    /// @notice Open a staked room. The server calls this before players join.
    /// @param roomId    Opaque room identifier (room code hash).
    /// @param stake     Entry fee in USDC base units (6 decimals).
    /// @param maxSeats  Maximum number of staked seats.
    function openRoom(bytes32 roomId, uint256 stake, uint8 maxSeats) external onlyOperator {
        Room storage room = rooms[roomId];
        require(!room.opened && !room.settled, "room exists");
        require(stake > 0, "stake=0");
        require(maxSeats >= 2, "seats<2");
        room.stake = stake;
        room.maxSeats = maxSeats;
        room.opened = true;
        emit RoomOpened(roomId, stake, maxSeats);
    }

    /// @notice Join a staked room. Caller must approve this contract first.
    function joinStaked(bytes32 roomId) external {
        Room storage room = rooms[roomId];
        require(room.opened && !room.settled && !room.cancelled, "room closed");
        require(room.stakedSeats < room.maxSeats, "room full");
        require(!room.paid[msg.sender], "already paid");
        room.paid[msg.sender] = true;
        room.players.push(msg.sender);
        room.stakedSeats += 1;
        require(usdc.transferFrom(msg.sender, address(this), room.stake), "usdc transfer");
        emit SeatPaid(roomId, msg.sender, room.stake);
    }

    /// @notice Settle a finished race. Winners must be staked players.
    ///         Duplicate or non-staked winners revert. A staked room starts
    ///         with at least three staked seats, so settlement always names
    ///         exactly three winners and pays 50% / 30% / 20%.
    function settle(bytes32 roomId, address[3] calldata winners) external onlyOperator {
        Room storage room = rooms[roomId];
        require(room.opened && !room.settled && !room.cancelled, "room closed");
        uint256 pot = room.stake * room.stakedSeats;
        require(pot > 0, "empty pot");

        address[3] memory paidWinners = [address(0), address(0), address(0)];
        uint8 count = 0;
        for (uint8 i = 0; i < 3; i++) {
            address winner = winners[i];
            if (winner == address(0)) continue;
            require(room.paid[winner], "winner not staked");
            for (uint8 j = 0; j < count; j++) {
                require(paidWinners[j] != winner, "duplicate winner");
            }
            paidWinners[count] = winner;
            count += 1;
        }
        require(count == 3, "need 3 winners");

        room.settled = true;

        // 50 / 30 / 20 with the remainder absorbed by 3rd to avoid dust.
        uint256[3] memory amounts;
        amounts[0] = (pot * payoutBps[0]) / BPS;
        amounts[1] = (pot * payoutBps[1]) / BPS;
        amounts[2] = pot - amounts[0] - amounts[1];

        for (uint8 k = 0; k < count; k++) {
            require(usdc.transfer(paidWinners[k], amounts[k]), "payout failed");
        }
        emit Settled(roomId, paidWinners, pot);
    }

    /// @notice Refund every staked player if a room is cancelled before results.
    function cancelRoom(bytes32 roomId) external onlyOperator {
        Room storage room = rooms[roomId];
        require(room.opened && !room.settled && !room.cancelled, "room closed");
        room.cancelled = true;
        for (uint256 i = 0; i < room.players.length; i++) {
            address player = room.players[i];
            if (!room.paid[player]) continue;
            room.paid[player] = false;
            require(usdc.transfer(player, room.stake), "refund failed");
            emit Refunded(roomId, player, room.stake);
        }
    }

    function roomInfo(bytes32 roomId)
        external
        view
        returns (uint256 stake, uint8 maxSeats, uint8 stakedSeats,
                 bool opened, bool settled, bool cancelled)
    {
        Room storage room = rooms[roomId];
        return (room.stake, room.maxSeats, room.stakedSeats,
                room.opened, room.settled, room.cancelled);
    }

    function hasPaid(bytes32 roomId, address player) external view returns (bool) {
        return rooms[roomId].paid[player];
    }
}
