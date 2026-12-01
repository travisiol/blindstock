// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// @notice Minimal Chainlink price feed interface (optional value check at fulfilment).
interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title Blind Stock boxes
/// @notice A sealed box, paid in USDG, that opens on a real slice of a tokenized stock drawn at random.
///
/// How a box is drawn (the same text as on the site):
///   - the keeper publishes `seedHash = keccak256(seed)` when a round opens, before anyone pays;
///   - each box gets its id when it is paid;
///   - when the round closes the keeper reveals `seed`; the contract checks it against `seedHash`;
///   - roll = keccak256(seed, box id) mod 10,000 -> tier; a second hash picks the stock inside the tier.
/// Anyone can recompute every box from the published seed. The keeper cannot change the seed after sales,
/// and cannot choose which stock a box gets: `fulfil` only accepts the stock the draw picked.
///
/// Money safety: the box price stays in this contract until the stock is delivered. If a round is not revealed
/// in time, or a box is not delivered in time, the payer gets the price back (`refund`).
///
/// Gifts: the buyer creates a one-time key in the browser and only sends its address (`giftKey`). The link holds
/// the private key in its #fragment (never sent to a server). Whoever has the link signs "send this box to <wallet>",
/// and anyone (a relayer or the recipient) submits `claim`. Unclaimed gifts go back to the buyer after `giftExpiry`.
contract BlindStockBoxes is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ types

    enum Status {
        None,
        Sealed, // paid, waiting for the draw
        Delivered, // stock sent to the owner (or held here for an unclaimed gift)
        Refunded
    }

    struct Tier {
        uint16 upTo; // exclusive upper bound of the roll (0..10000), tiers are ordered
        uint64 valueUsd; // value of the slice, in USDG units (6 decimals)
        address[] tokens; // stocks this tier can draw (one is picked by hash)
    }

    struct Round {
        bytes32 seedHash;
        bytes32 seed;
        uint64 firstBox;
        uint64 lastBox; // inclusive, set at close
        uint64 closedAt;
        bool closed;
        bool revealed;
        uint256 priceUsd; // box price for this round (USDG units)
    }

    struct Box {
        address payer; // who paid (gets the refund, and the box back if a gift expires)
        address owner; // who receives the stock; zero while a gift is unclaimed
        address giftKey; // one-time gift key, zero for a normal box
        uint32 round;
        uint64 paidAt;
        Status status;
        address token; // filled at delivery
        uint256 amount; // filled at delivery
    }

    // ------------------------------------------------------------------ storage

    uint16 public constant ROLL_RANGE = 10_000;
    uint256 public constant MAX_PER_TX = 20;

    IERC20 public immutable usdg;
    address public keeper;
    address public treasury;

    uint64 public revealDeadline = 6 hours; // after close, the seed must be revealed within this delay
    uint64 public deliveryDeadline = 24 hours; // after reveal, each box must be delivered within this delay
    uint64 public giftExpiry = 60 days; // an unclaimed gift goes back to the payer after this
    uint16 public minValueBps = 9_500; // with a price feed set, a delivery must be worth at least 95% of the tier

    Tier[] internal _tiers; // current odds table, copied into each round at open
    mapping(uint256 => Tier[]) internal _roundTiers;
    mapping(address => address) public priceFeed; // stock token -> Chainlink feed (USD, optional)

    uint256 public price; // box price for new rounds, USDG units
    uint256 public currentRound; // 0 = no round yet
    uint256 public nextBoxId = 1;

    mapping(uint256 => Round) public rounds;
    mapping(uint256 => Box) public boxes;
    mapping(address => uint256) public heldForGifts; // stock held here for unclaimed gifts (not part of the vault)

    // ------------------------------------------------------------------ events

    event RoundOpened(uint256 indexed round, bytes32 seedHash, uint64 firstBox, uint256 priceUsd);
    event RoundClosed(uint256 indexed round, uint64 lastBox);
    event SeedRevealed(uint256 indexed round, bytes32 seed);
    event BoxPaid(uint256 indexed boxId, uint256 indexed round, address indexed payer, address giftKey);
    event BoxDelivered(uint256 indexed boxId, address indexed to, address token, uint256 amount, uint256 valueUsd);
    event GiftClaimed(uint256 indexed boxId, address indexed to);
    event GiftExpired(uint256 indexed boxId, address indexed payer);
    event BoxRefunded(uint256 indexed boxId, address indexed to, uint256 amount);
    event VaultWithdrawn(address token, address to, uint256 amount);
    event OddsSet(uint256 tiers);
    event KeeperSet(address keeper);
    event TreasurySet(address treasury);
    event PriceSet(uint256 price);
    event PriceFeedSet(address token, address feed);
    event DeadlinesSet(uint64 revealDeadline, uint64 deliveryDeadline, uint64 giftExpiry, uint16 minValueBps);

    // ------------------------------------------------------------------ errors

    error NotKeeper();
    error BadAmount();
    error NoOpenRound();
    error RoundStillOpen();
    error WrongSeed();
    error AlreadyRevealed();
    error NotRevealed();
    error NotSealed();
    error NotAGift();
    error AlreadyClaimed();
    error BadSignature();
    error TooEarly();
    error NotPayer();
    error BadOdds();
    error ValueTooLow();
    error StalePrice();
    error ZeroAddress();
    error NoPriceFeed();
    error VaultTooLow();

    // ------------------------------------------------------------------ setup

    constructor(IERC20 usdg_, address owner_, address keeper_, address treasury_, uint256 price_)
        Ownable(owner_)
    {
        if (address(usdg_) == address(0) || keeper_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        usdg = usdg_;
        keeper = keeper_;
        treasury = treasury_;
        price = price_;
        emit KeeperSet(keeper_);
        emit TreasurySet(treasury_);
        emit PriceSet(price_);
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert NotKeeper();
        _;
    }

    // ------------------------------------------------------------------ owner settings (apply to new rounds)

    /// @notice Sets the odds table used by the next rounds. Rounds already open keep their own copy.
    function setOdds(uint16[] calldata upTo, uint64[] calldata valueUsd, address[][] calldata tokens) external onlyOwner {
        uint256 n = upTo.length;
        if (n == 0 || n != valueUsd.length || n != tokens.length) revert BadOdds();
        delete _tiers;
        uint16 prev = 0;
        for (uint256 i; i < n; ++i) {
            if (upTo[i] <= prev || tokens[i].length == 0) revert BadOdds();
            for (uint256 j; j < tokens[i].length; ++j) if (tokens[i][j] == address(0)) revert ZeroAddress();
            prev = upTo[i];
            _tiers.push(Tier({upTo: upTo[i], valueUsd: valueUsd[i], tokens: tokens[i]}));
        }
        if (prev != ROLL_RANGE) revert BadOdds();
        emit OddsSet(n);
    }

    function setKeeper(address k) external onlyOwner {
        if (k == address(0)) revert ZeroAddress();
        keeper = k;
        emit KeeperSet(k);
    }

    function setTreasury(address t) external onlyOwner {
        if (t == address(0)) revert ZeroAddress();
        treasury = t;
        emit TreasurySet(t);
    }

    function setPrice(uint256 p) external onlyOwner {
        if (p == 0) revert BadAmount();
        price = p;
        emit PriceSet(p);
    }

    function setPriceFeed(address token, address feed) external onlyOwner {
        priceFeed[token] = feed;
        emit PriceFeedSet(token, feed);
    }

    function setDeadlines(uint64 reveal_, uint64 delivery_, uint64 gift_, uint16 minValueBps_) external onlyOwner {
        if (reveal_ == 0 || delivery_ == 0 || gift_ < 1 days || minValueBps_ > 10_000) revert BadAmount();
        revealDeadline = reveal_;
        deliveryDeadline = delivery_;
        giftExpiry = gift_;
        minValueBps = minValueBps_;
        emit DeadlinesSet(reveal_, delivery_, gift_, minValueBps_);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------ rounds (keeper)

    /// @notice Closes the current round (if any) and opens the next one with a new committed seed hash.
    function rotate(bytes32 nextSeedHash) external onlyKeeper {
        if (nextSeedHash == bytes32(0)) revert WrongSeed();
        if (_tiers.length == 0) revert BadOdds();
        uint256 r = currentRound;
        if (r != 0) _close(r);
        uint256 nr = r + 1;
        currentRound = nr;
        Round storage R = rounds[nr];
        R.seedHash = nextSeedHash;
        R.firstBox = uint64(nextBoxId);
        R.priceUsd = price;
        Tier[] storage dst = _roundTiers[nr];
        for (uint256 i; i < _tiers.length; ++i) dst.push(_tiers[i]);
        emit RoundOpened(nr, nextSeedHash, R.firstBox, price);
    }

    /// @notice Closes the current round without opening a new one (e.g. before a pause).
    function closeCurrent() external onlyKeeper {
        uint256 r = currentRound;
        if (r == 0 || rounds[r].closed) revert NoOpenRound();
        _close(r);
    }

    function _close(uint256 r) internal {
        Round storage R = rounds[r];
        if (R.closed) return;
        R.closed = true;
        R.closedAt = uint64(block.timestamp);
        R.lastBox = uint64(nextBoxId - 1);
        emit RoundClosed(r, R.lastBox);
    }

    /// @notice Reveals the seed of a closed round. It must match the hash published before the sales.
    function reveal(uint256 r, bytes32 seed) external onlyKeeper {
        Round storage R = rounds[r];
        if (!R.closed) revert RoundStillOpen();
        if (R.revealed) revert AlreadyRevealed();
        if (keccak256(abi.encodePacked(seed)) != R.seedHash) revert WrongSeed();
        R.seed = seed;
        R.revealed = true;
        emit SeedRevealed(r, seed);
    }

    // ------------------------------------------------------------------ buying

    /// @notice Pays `count` boxes in USDG. With a `giftKey`, the boxes wait for whoever holds the gift link.
    function buy(uint256 count, address giftKey) external whenNotPaused nonReentrant returns (uint256 firstId) {
        if (count == 0 || count > MAX_PER_TX) revert BadAmount();
        uint256 r = currentRound;
        Round storage R = rounds[r];
        if (r == 0 || R.closed) revert NoOpenRound();
        uint256 cost = R.priceUsd * count;
        usdg.safeTransferFrom(msg.sender, address(this), cost);
        firstId = nextBoxId;
        for (uint256 i; i < count; ++i) {
            uint256 id = firstId + i;
            boxes[id] = Box({
                payer: msg.sender,
                owner: giftKey == address(0) ? msg.sender : address(0),
                giftKey: giftKey,
                round: uint32(r),
                paidAt: uint64(block.timestamp),
                status: Status.Sealed,
                token: address(0),
                amount: 0
            });
            emit BoxPaid(id, r, msg.sender, giftKey);
        }
        nextBoxId = firstId + count;
    }

    // ------------------------------------------------------------------ the draw (pure functions of public data)

    function rollOf(uint256 boxId) public view returns (uint256) {
        Round storage R = rounds[boxes[boxId].round];
        if (!R.revealed) revert NotRevealed();
        return uint256(keccak256(abi.encodePacked(R.seed, boxId))) % ROLL_RANGE;
    }

    /// @return tier index (0 = most common), the stock token drawn, and the slice value in USDG units.
    function drawOf(uint256 boxId) public view returns (uint256 tier, address token, uint256 valueUsd) {
        uint256 roll = rollOf(boxId);
        Tier[] storage T = _roundTiers[boxes[boxId].round];
        for (tier = 0; tier < T.length; ++tier) if (roll < T[tier].upTo) break;
        Tier storage t = T[tier];
        uint256 pick = uint256(keccak256(abi.encodePacked(rounds[boxes[boxId].round].seed, boxId, "pick"))) % t.tokens.length;
        return (tier, t.tokens[pick], t.valueUsd);
    }

    // ------------------------------------------------------------------ delivery (keeper)

    /// @notice Delivers the drawn stock. The keeper bought it beforehand; this pulls it from the keeper.
    /// The token is the one the draw picked; with a price feed, the amount must be worth the tier value.
    function fulfil(uint256 boxId, uint256 amount) external onlyKeeper nonReentrant {
        Box storage B = boxes[boxId];
        if (B.status != Status.Sealed) revert NotSealed();
        if (amount == 0) revert BadAmount();
        (, address token, uint256 valueUsd) = drawOf(boxId);
        _checkValue(token, amount, valueUsd);
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        _deliver(boxId, B, token, amount, valueUsd);
    }

    /// @notice Delivers a box from the stock vault held by this contract, at the oracle price.
    /// Anyone can call it once the seed is revealed: if the vault holds the stock, a winning box cannot be withheld.
    function deliverFromVault(uint256 boxId) external nonReentrant {
        Box storage B = boxes[boxId];
        if (B.status != Status.Sealed) revert NotSealed();
        (, address token, uint256 valueUsd) = drawOf(boxId);
        address feed = priceFeed[token];
        if (feed == address(0)) revert NoPriceFeed();
        (uint256 answer, uint8 fd) = _price(feed);
        uint256 amount = (valueUsd * (10 ** (uint256(fd) + 12)) + answer - 1) / answer; // round up
        uint256 free = IERC20(token).balanceOf(address(this)) - heldForGifts[token];
        if (free < amount) revert VaultTooLow();
        _deliver(boxId, B, token, amount, valueUsd);
    }

    function _deliver(uint256 boxId, Box storage B, address token, uint256 amount, uint256 valueUsd) internal {
        B.status = Status.Delivered;
        B.token = token;
        B.amount = amount;
        uint256 paid = rounds[B.round].priceUsd;
        if (B.owner == address(0)) heldForGifts[token] += amount; // waits here for the gift link
        else IERC20(token).safeTransfer(B.owner, amount);
        usdg.safeTransfer(treasury, paid); // the box price is released only once the stock is delivered
        emit BoxDelivered(boxId, B.owner, token, amount, valueUsd);
    }

    /// @notice The owner can take stock out of the vault, never the part held for unclaimed gifts.
    function withdrawVault(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (token == address(usdg)) revert BadAmount(); // box prices are not vault money
        uint256 free = IERC20(token).balanceOf(address(this)) - heldForGifts[token];
        if (amount > free) revert VaultTooLow();
        IERC20(token).safeTransfer(to, amount);
        emit VaultWithdrawn(token, to, amount);
    }

    function _checkValue(address token, uint256 amount, uint256 valueUsd) internal view {
        address feed = priceFeed[token];
        if (feed == address(0)) return;
        (uint256 answer, uint8 fd) = _price(feed);
        // amount has 18 decimals (stock tokens); value in 6 decimals (USDG)
        uint256 worth = (amount * answer) / (10 ** (uint256(fd) + 12));
        if (worth * 10_000 < valueUsd * minValueBps) revert ValueTooLow();
    }

    function _price(address feed) internal view returns (uint256 answer, uint8 fd) {
        (, int256 a,, uint256 updatedAt,) = AggregatorV3Interface(feed).latestRoundData();
        // stock feeds do not move on weekends: accept up to 4 days old
        if (a <= 0 || block.timestamp - updatedAt > 4 days) revert StalePrice();
        return (uint256(a), AggregatorV3Interface(feed).decimals());
    }

    // ------------------------------------------------------------------ gifts

    /// @notice The message the gift key signs (EIP-191 personal_sign of this hash).
    function giftDigest(uint256 boxId, address to) public view returns (bytes32) {
        return keccak256(abi.encodePacked("Blind Stock gift", block.chainid, address(this), boxId, to));
    }

    /// @notice Sends a gift box to `to`. Anyone may submit it with the signature made by the gift link key.
    function claim(uint256 boxId, address to, bytes calldata signature) external nonReentrant {
        Box storage B = boxes[boxId];
        if (B.giftKey == address(0)) revert NotAGift();
        if (B.owner != address(0) || B.status == Status.Refunded) revert AlreadyClaimed();
        if (to == address(0)) revert ZeroAddress();
        bytes32 h = MessageHashUtils.toEthSignedMessageHash(giftDigest(boxId, to));
        if (ECDSA.recover(h, signature) != B.giftKey) revert BadSignature();
        B.owner = to;
        emit GiftClaimed(boxId, to);
        if (B.status == Status.Delivered) {
            heldForGifts[B.token] -= B.amount;
            IERC20(B.token).safeTransfer(to, B.amount);
        }
    }

    /// @notice An unclaimed gift goes back to the payer after `giftExpiry`.
    function expireGift(uint256 boxId) external nonReentrant {
        Box storage B = boxes[boxId];
        if (B.giftKey == address(0)) revert NotAGift();
        if (B.owner != address(0) || B.status == Status.Refunded) revert AlreadyClaimed();
        if (block.timestamp < B.paidAt + giftExpiry) revert TooEarly();
        B.owner = B.payer;
        emit GiftExpired(boxId, B.payer);
        if (B.status == Status.Delivered) {
            heldForGifts[B.token] -= B.amount;
            IERC20(B.token).safeTransfer(B.payer, B.amount);
        }
    }

    // ------------------------------------------------------------------ refunds

    /// @notice Gives the box price back to the payer if the draw or the delivery did not happen in time.
    function refund(uint256 boxId) external nonReentrant {
        Box storage B = boxes[boxId];
        if (B.status != Status.Sealed) revert NotSealed();
        Round storage R = rounds[B.round];
        bool late;
        if (!R.closed) late = block.timestamp > B.paidAt + revealDeadline + deliveryDeadline; // round never closed
        else if (!R.revealed) late = block.timestamp > R.closedAt + revealDeadline;
        else late = block.timestamp > R.closedAt + revealDeadline + deliveryDeadline;
        if (!late) revert TooEarly();
        B.status = Status.Refunded;
        uint256 paid = R.priceUsd;
        emit BoxRefunded(boxId, B.payer, paid);
        usdg.safeTransfer(B.payer, paid);
    }

    // ------------------------------------------------------------------ views for the site and the keeper

    function tiersOf(uint256 r) external view returns (Tier[] memory) {
        return r == 0 ? _tiers : _roundTiers[r];
    }

    function boxView(uint256 boxId)
        external
        view
        returns (Box memory b, bool revealed, uint256 roll, uint256 tier, address drawnToken, uint256 valueUsd)
    {
        b = boxes[boxId];
        revealed = rounds[b.round].revealed;
        if (revealed && b.status != Status.None) {
            roll = rollOf(boxId);
            (tier, drawnToken, valueUsd) = drawOf(boxId);
        }
    }
}
