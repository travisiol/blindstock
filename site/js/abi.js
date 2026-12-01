// The parts of BlindStockBoxes and ERC-20 the site uses (same file as keeper/abi.mjs).
export const boxesAbi = [
  { type: "function", name: "currentRound", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "nextBoxId", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "price", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "usdg", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function", name: "rounds", stateMutability: "view", inputs: [{ type: "uint256" }],
    outputs: [
      { name: "seedHash", type: "bytes32" }, { name: "seed", type: "bytes32" }, { name: "firstBox", type: "uint64" },
      { name: "lastBox", type: "uint64" }, { name: "closedAt", type: "uint64" }, { name: "closed", type: "bool" },
      { name: "revealed", type: "bool" }, { name: "priceUsd", type: "uint256" },
    ],
  },
  {
    type: "function", name: "boxes", stateMutability: "view", inputs: [{ type: "uint256" }],
    outputs: [
      { name: "payer", type: "address" }, { name: "owner", type: "address" }, { name: "giftKey", type: "address" },
      { name: "round", type: "uint32" }, { name: "paidAt", type: "uint64" }, { name: "status", type: "uint8" },
      { name: "token", type: "address" }, { name: "amount", type: "uint256" },
    ],
  },
  {
    type: "function", name: "drawOf", stateMutability: "view", inputs: [{ type: "uint256" }],
    outputs: [{ name: "tier", type: "uint256" }, { name: "token", type: "address" }, { name: "valueUsd", type: "uint256" }],
  },
  {
    type: "function", name: "tiersOf", stateMutability: "view", inputs: [{ type: "uint256" }],
    outputs: [{ type: "tuple[]", components: [{ name: "upTo", type: "uint16" }, { name: "valueUsd", type: "uint64" }, { name: "tokens", type: "address[]" }] }],
  },
  {
    type: "function", name: "boxView", stateMutability: "view", inputs: [{ type: "uint256" }],
    outputs: [
      { name: "b", type: "tuple", components: [
        { name: "payer", type: "address" }, { name: "owner", type: "address" }, { name: "giftKey", type: "address" },
        { name: "round", type: "uint32" }, { name: "paidAt", type: "uint64" }, { name: "status", type: "uint8" },
        { name: "token", type: "address" }, { name: "amount", type: "uint256" },
      ] },
      { name: "revealed", type: "bool" }, { name: "roll", type: "uint256" }, { name: "tier", type: "uint256" },
      { name: "drawnToken", type: "address" }, { name: "valueUsd", type: "uint256" },
    ],
  },
  { type: "function", name: "giftDigest", stateMutability: "view", inputs: [{ type: "uint256" }, { type: "address" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "rotate", stateMutability: "nonpayable", inputs: [{ type: "bytes32" }], outputs: [] },
  { type: "function", name: "reveal", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "bytes32" }], outputs: [] },
  { type: "function", name: "fulfil", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "uint256" }], outputs: [] },
  { type: "function", name: "buy", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "claim", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "address" }, { type: "bytes" }], outputs: [] },
  {
    type: "event", name: "BoxPaid",
    inputs: [{ name: "boxId", type: "uint256", indexed: true }, { name: "round", type: "uint256", indexed: true }, { name: "payer", type: "address", indexed: true }, { name: "giftKey", type: "address", indexed: false }],
  },
  {
    type: "event", name: "BoxDelivered",
    inputs: [{ name: "boxId", type: "uint256", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "token", type: "address", indexed: false }, { name: "amount", type: "uint256", indexed: false }, { name: "valueUsd", type: "uint256", indexed: false }],
  },
];

export const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
];

export const STATUS = ["None", "Sealed", "Delivered", "Refunded"];
