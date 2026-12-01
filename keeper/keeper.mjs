// Blind Stock keeper.
//
// Every ROUND_SECONDS it:
//   1. takes the seed of the next round (derived from SEED_SECRET, or a random one written to state/seeds.json first), THEN closes the current round and opens the next one
//      with keccak256(seed) committed on-chain (rotate);
//   2. reveals the seed of every closed round (reveal) — the contract checks it against the committed hash;
//   3. for every paid box of a revealed round: reads the drawn stock and value from the contract, buys that
//      value of the stock on KyberSwap with USDG from the keeper wallet, and delivers it (fulfil).
//
// DRY_RUN=1 (the default) reads the chain and prints what it would do; it never signs anything.
// Secrets (KEEPER_KEY, SEED_SECRET, seeds) stay on this machine / server: never in the site, never in a shared file.
// With SEED_SECRET (32 bytes hex), the seed of round r is keccak256(SEED_SECRET, r): nothing to back up but that
// secret, and a server that loses its disk can still reveal every round. Revealing one seed does not reveal the secret.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPublicClient, createWalletClient, http, defineChain, formatUnits, maxUint256, keccak256, encodePacked } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { boxesAbi, erc20Abi } from "./abi.mjs";
import { seedHash } from "./draw.mjs";

const env = (k, d) => (process.env[k] ?? "").trim() || d;
const RPC_URL = env("ROBINHOOD_RPC_URL", "https://rpc.mainnet.chain.robinhood.com");
const CONTRACT = env("BOXES_CONTRACT", "");
const KEEPER_KEY = env("KEEPER_KEY", "");
const DRY_RUN = env("DRY_RUN", "1") !== "0";
const ROUND_SECONDS = Number(env("ROUND_SECONDS", "120"));
const SLIPPAGE_BPS = Number(env("SLIPPAGE_BPS", "50"));
const BUY_BUFFER_BPS = Number(env("BUY_BUFFER_BPS", "100")); // buy 1% more than the tier value, to cover slippage
const KYBER = "https://aggregator-api.kyberswap.com/robinhood/api/v1";
const STATE_DIR = env("STATE_DIR", path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "state"));
const ONCE = process.argv.includes("--once");
// local tests only: SWAP_MODE=local-mint mints test stock (MockToken) at LOCAL_PRICE $ instead of calling KyberSwap
const SWAP_MODE = env("SWAP_MODE", "kyber");
const LOCAL_PRICE = Number(env("LOCAL_PRICE", "250"));
const CHAIN_ID = Number(env("CHAIN_ID", "4663"));
const SEED_SECRET = env("SEED_SECRET", "");
if (SEED_SECRET && !/^0x[0-9a-fA-F]{64}$/.test(SEED_SECRET)) { console.error("SEED_SECRET must be 0x + 64 hex characters"); process.exit(1); }
const derivedSeed = (r) => (SEED_SECRET ? keccak256(encodePacked(["bytes32", "uint256"], [SEED_SECRET, BigInt(r)])) : null);

export const robinhood = defineChain({
  id: CHAIN_ID,
  name: CHAIN_ID === 4663 ? "Robinhood Chain" : "Local test chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ----------------------------------------------------------------- seeds (secret until revealed)
fs.mkdirSync(STATE_DIR, { recursive: true });
const SEEDS = path.join(STATE_DIR, "seeds.json");
const loadSeeds = () => (fs.existsSync(SEEDS) ? JSON.parse(fs.readFileSync(SEEDS, "utf8")) : {});
const saveSeeds = (s) => { fs.writeFileSync(SEEDS + ".tmp", JSON.stringify(s, null, 1)); fs.renameSync(SEEDS + ".tmp", SEEDS); };

// ----------------------------------------------------------------- clients
if (!CONTRACT) {
  console.log("BOXES_CONTRACT is not set: the contract is not deployed yet. Nothing to do.");
  process.exit(0);
}
const pub = createPublicClient({ chain: robinhood, transport: http(RPC_URL, { fetchOptions: { headers: { "User-Agent": "blindstock-keeper/0.1" } } }) });
const account = KEEPER_KEY ? privateKeyToAccount(KEEPER_KEY) : null;
const wallet = account ? createWalletClient({ account, chain: robinhood, transport: http(RPC_URL) }) : null;
if (!DRY_RUN && !wallet) throw new Error("KEEPER_KEY is required when DRY_RUN=0");

// viem returns several outputs as an array: give them their names back (rounds, boxes)
const named = (functionName, v) => {
  const f = boxesAbi.find((x) => x.name === functionName && x.type === "function");
  if (!Array.isArray(v) || f.outputs.length < 2 || !f.outputs.every((o) => o.name)) return v;
  return Object.fromEntries(f.outputs.map((o, i) => [o.name, v[i]]));
};
const read = async (functionName, args = []) => named(functionName, await pub.readContract({ address: CONTRACT, abi: boxesAbi, functionName, args }));
async function send(functionName, args, address = CONTRACT, abi = boxesAbi) {
  if (DRY_RUN) { log("[dry-run]", functionName, args.map(String).join(", ")); return null; }
  const hash = await wallet.writeContract({ address, abi, functionName, args });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${functionName} reverted: ${hash}`);
  log(functionName, "ok", hash);
  return rc;
}

// ----------------------------------------------------------------- KyberSwap
async function kyberBuy(tokenIn, tokenOut, amountIn) {
  if (SWAP_MODE === "local-mint") {
    const amountOut = (amountIn * 10n ** 12n * 10n ** 18n) / BigInt(Math.round(LOCAL_PRICE * 1e6)) / 10n ** 12n;
    await send("mint", [account.address, amountOut], tokenOut, [{ type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] }]);
    return { amountOut };
  }
  const q = await fetch(`${KYBER}/routes?tokenIn=${tokenIn}&tokenOut=${tokenOut}&amountIn=${amountIn}`, { headers: { "x-client-id": "blindstock" } }).then((r) => r.json());
  const routeSummary = q?.data?.routeSummary;
  if (!routeSummary) throw new Error("no route: " + (q?.message || "unknown"));
  if (DRY_RUN) return { amountOut: BigInt(routeSummary.amountOut), dry: true, usdOut: routeSummary.amountOutUsd };
  const b = await fetch(`${KYBER}/route/build`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-client-id": "blindstock" },
    body: JSON.stringify({ routeSummary, sender: account.address, recipient: account.address, slippageTolerance: SLIPPAGE_BPS, deadline: Math.floor(Date.now() / 1000) + 600 }),
  }).then((r) => r.json());
  const tx = b?.data;
  if (!tx?.data || !tx?.routerAddress) throw new Error("build failed: " + (b?.message || "unknown"));
  const allowance = await pub.readContract({ address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [account.address, tx.routerAddress] });
  if (allowance < amountIn) await send("approve", [tx.routerAddress, maxUint256], tokenIn, erc20Abi);
  const before = await pub.readContract({ address: tokenOut, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
  const hash = await wallet.sendTransaction({ to: tx.routerAddress, data: tx.data, value: 0n });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error("swap reverted " + hash);
  const after = await pub.readContract({ address: tokenOut, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
  log("swap ok", hash);
  return { amountOut: after - before, hash };
}

// ----------------------------------------------------------------- one pass
async function tick() {
  const seeds = loadSeeds();
  const cur = Number(await read("currentRound"));
  const next = await read("nextBoxId");
  const now = Math.floor(Date.now() / 1000);

  // 1. rounds: open the first one, or rotate when the current one is old enough and has boxes
  let rotateNow = cur === 0;
  if (cur > 0) {
    const R = await read("rounds", [BigInt(cur)]);
    const hasBoxes = next > R.firstBox;
    const openedAt = seeds[cur]?.openedAt ?? 0;
    if (!R.closed && hasBoxes && now - openedAt >= ROUND_SECONDS) rotateNow = true;
  }
  if (rotateNow) {
    const seed = derivedSeed(cur + 1) ?? "0x" + crypto.randomBytes(32).toString("hex");
    seeds[cur + 1] = { seed, openedAt: now }; // saved BEFORE the commit: a lost seed would block a round
    saveSeeds(seeds);
    await send("rotate", [seedHash(seed)]);
    log(`round ${cur + 1} opened`, cur ? `(round ${cur} closed)` : "");
  }

  // 2. reveal every closed round we hold a seed for, 3. deliver its boxes
  const last = Number(await read("currentRound"));
  for (let r = Math.max(1, last - 50); r <= last; r++) {
    const R = await read("rounds", [BigInt(r)]);
    if (!R.closed) continue;
    if (!R.revealed) {
      const s = seeds[r]?.seed ?? derivedSeed(r);
      if (!s) { log(`round ${r}: seed missing on this machine, cannot reveal (boxes will be refundable)`); continue; }
      if (DRY_RUN) { log(`[dry-run] reveal round ${r}`); continue; }
      await send("reveal", [BigInt(r), s]);
    }
    for (let id = R.firstBox; id <= R.lastBox; id++) {
      const B = await read("boxes", [id]);
      if (Number(B.status) !== 1) continue; // only sealed boxes
      const { tier, token, valueUsd } = await read("drawOf", [id]);
      const usdg = await read("usdg");
      const amountIn = (valueUsd * BigInt(10_000 + BUY_BUFFER_BPS)) / 10_000n;
      try {
        const { amountOut, usdOut } = await kyberBuy(usdg, token, amountIn);
        log(`box ${id}: tier ${tier}, ${formatUnits(valueUsd, 6)} $ -> ${formatUnits(amountOut, 18)} of ${token}${usdOut ? ` (~${Number(usdOut).toFixed(2)} $)` : ""}`);
        if (!DRY_RUN) {
          const allowance = await pub.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [account.address, CONTRACT] });
          if (allowance < amountOut) await send("approve", [CONTRACT, maxUint256], token, erc20Abi);
          await send("fulfil", [id, amountOut]);
        }
      } catch (e) {
        log(`box ${id}: delivery failed, will retry next pass:`, e.message);
      }
      await sleep(400);
    }
  }
}

log(`keeper start, contract ${CONTRACT}, ${DRY_RUN ? "DRY RUN" : "LIVE"}, round ${ROUND_SECONDS}s`);
do {
  try { await tick(); } catch (e) { log("pass failed:", e.message); }
  if (!ONCE) await sleep(15_000);
} while (!ONCE);
