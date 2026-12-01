// Anyone can run this: it reads the revealed seed and the odds of a round from the contract, recomputes every
// box with the published formula, and checks the stock each box received.
//   node verify.mjs <round>     (env: BOXES_CONTRACT, ROBINHOOD_RPC_URL)
import { createPublicClient, http, formatUnits } from "viem";
import { boxesAbi, STATUS } from "./abi.mjs";
import { drawOf, seedHash } from "./draw.mjs";

const RPC = process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const CONTRACT = process.env.BOXES_CONTRACT;
const r = BigInt(process.argv[2] || "1");
if (!CONTRACT) { console.log("Set BOXES_CONTRACT."); process.exit(1); }
const pub = createPublicClient({ transport: http(RPC, { fetchOptions: { headers: { "User-Agent": "blindstock-verify/0.1" } } }) });
const read = (functionName, args) => pub.readContract({ address: CONTRACT, abi: boxesAbi, functionName, args });

const [seedHashOnChain, seed, firstBox, lastBox, , closed, revealed] = await read("rounds", [r]);
if (!revealed) { console.log(`Round ${r} is ${closed ? "closed, seed not revealed yet" : "still open"}.`); process.exit(0); }
const ok = seedHash(seed) === seedHashOnChain;
console.log(`Round ${r}: seed ${seed}\n  keccak256(seed) = ${seedHash(seed)} ${ok ? "== committed hash ✓" : "!= committed hash ✗"}`);
const tiers = (await read("tiersOf", [r])).map((t) => ({ upTo: t.upTo, valueUsd: t.valueUsd, tokens: t.tokens }));
const names = ["common", "rare", "legendary"];
let bad = 0;
for (let id = firstBox; id <= lastBox; id++) {
  const d = drawOf(seed, id, tiers);
  const b = await read("boxes", [id]);
  const status = STATUS[Number(b[5])];
  const match = status !== "Delivered" || b[6].toLowerCase() === d.token.toLowerCase();
  if (!match) bad++;
  console.log(`  box ${id}: roll ${String(d.roll).padStart(4, "0")} -> ${names[d.tier] ?? d.tier}, ${d.token}, ${formatUnits(d.valueUsd, 6)} $ · ${status}${status === "Delivered" ? ` ${formatUnits(b[7], 18)} delivered ${match ? "✓" : "✗ WRONG STOCK"}` : ""}`);
}
process.exitCode = ok && !bad ? 0 : 2;
