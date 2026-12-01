// Read-only check: can a Stock Token on Robinhood Chain be sent to a brand-new wallet, and to a contract?
// Finds a real holder in recent Transfer logs, then simulates transfer() from it with eth_call. Nothing is sent.
import { writeFileSync } from "node:fs";
const RPC = process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const STOCKS = {
  SPY: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C",
  NVDA: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
  COIN: "0x6330D8C3178a418788dF01a47479c0ce7CCF450b",
  ANT: "0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373",
  SPCX: "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
};
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"; // an existing contract, used as a "contract recipient"
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const H = { "Content-Type": "application/json", "User-Agent": "blindstock-check/0.1" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpc(method, params) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(RPC, { method: "POST", headers: H, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = await r.json().catch(() => ({ error: { message: "bad json " + r.status } }));
    if (!j.error) return j.result;
    if (/rate|limit|429/i.test(j.error.message) && i < 3) { await sleep(1500 * (i + 1)); continue; }
    const e = new Error(j.error.message); e.data = j.error.data; throw e;
  }
}
const pad = (a) => a.toLowerCase().replace("0x", "").padStart(64, "0");
const balanceOf = async (t, a) => BigInt(await rpc("eth_call", [{ to: t, data: "0x70a08231" + pad(a) }, "latest"]));
async function simulate(token, from, to, amount) {
  const data = "0xa9059cbb" + pad(to) + amount.toString(16).padStart(64, "0");
  try {
    const r = await rpc("eth_call", [{ from, to: token, data }, "latest"]);
    return { ok: BigInt(r || "0x0") === 1n || r === "0x", returned: r };
  } catch (e) { return { ok: false, error: e.message, data: e.data }; }
}

const latest = parseInt(await rpc("eth_blockNumber", []), 16);
const fresh = "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");
const out = { at: new Date().toISOString(), block: latest, freshWallet: fresh, stocks: {} };
for (const [sym, token] of Object.entries(STOCKS)) {
  let holder = null, span = 5000;
  for (let to = latest; !holder && to > latest - 2_000_000; to -= span) {
    const logs = await rpc("eth_getLogs", [{ address: token, topics: [TRANSFER], fromBlock: "0x" + Math.max(0, to - span).toString(16), toBlock: "0x" + to.toString(16) }]).catch((e) => { if (/range|limit|too many/i.test(e.message)) span = Math.max(500, span / 4); return []; });
    for (const l of logs.reverse()) {
      const cand = "0x" + l.topics[2].slice(26);
      if (/^0x0+$/.test(cand)) continue;
      const code = await rpc("eth_getCode", [cand, "latest"]);
      if (code !== "0x") continue; // want a plain wallet
      const bal = await balanceOf(token, cand);
      if (bal > 0n) { holder = { address: cand, balance: bal.toString() }; break; }
      await sleep(150);
    }
    await sleep(300);
  }
  if (!holder) { out.stocks[sym] = { noHolderFound: true }; continue; }
  const amt = BigInt(holder.balance) < 10n ** 15n ? BigInt(holder.balance) : 10n ** 15n; // 0.001 share at most
  out.stocks[sym] = {
    holder: holder.address,
    toFreshWallet: await simulate(token, holder.address, fresh, amt),
    toContract: await simulate(token, holder.address, USDG, amt),
  };
  console.log(sym, JSON.stringify(out.stocks[sym]));
  await sleep(800);
}
const file = `check-transfer-${new Date().toISOString().slice(0, 10)}.json`;
writeFileSync(new URL(file, import.meta.url), JSON.stringify(out, null, 2));
console.log("saved", file);
