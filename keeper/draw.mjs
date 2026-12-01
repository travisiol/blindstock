// The Blind Stock draw, in plain JavaScript. Same formula as the contract and the site:
//   roll = keccak256(seed, box id) mod 10,000
//   pick = keccak256(seed, box id, "pick") mod (number of stocks in the tier)
// Anyone can run it with the seed published on-chain to check any box.
import { encodePacked, keccak256 } from "viem";

export const ROLL_RANGE = 10_000n;

export function rollOf(seed, boxId) {
  return BigInt(keccak256(encodePacked(["bytes32", "uint256"], [seed, BigInt(boxId)]))) % ROLL_RANGE;
}

export function pickOf(seed, boxId, n) {
  return BigInt(keccak256(encodePacked(["bytes32", "uint256", "string"], [seed, BigInt(boxId), "pick"]))) % BigInt(n);
}

/** tiers: [{ upTo, valueUsd, tokens: [address] }] in order, the last upTo is 10000. */
export function drawOf(seed, boxId, tiers) {
  const roll = rollOf(seed, boxId);
  const tier = tiers.findIndex((t) => roll < BigInt(t.upTo));
  const t = tiers[tier];
  const token = t.tokens[Number(pickOf(seed, boxId, t.tokens.length))];
  return { roll, tier, token, valueUsd: BigInt(t.valueUsd) };
}

export const seedHash = (seed) => keccak256(encodePacked(["bytes32"], [seed]));
