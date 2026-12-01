// Read-only check of Robinhood Chain: token decimals and KyberSwap routes USDG -> stock for each tier value.
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const KYBER = "https://aggregator-api.kyberswap.com/robinhood/api/v1";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const STOCKS = {
  SPY: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C",
  NVDA: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
  COIN: "0x6330D8C3178a418788dF01a47479c0ce7CCF450b",
  ANT: "0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373",
  SPCX: "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
};
const H = { "Content-Type": "application/json", "User-Agent": "blindstock-check/0.1" };
const call = async (to, data) => {
  const r = await fetch(RPC, { method: "POST", headers: H, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dec = async (a) => parseInt(await call(a, "0x313ce567"), 16);
const out = { usdgDecimals: await dec(USDG), stocks: {} };
const values = { SPY: 6.3, NVDA: 15, COIN: 15, ANT: 100, SPCX: 100 };
for (const [s, a] of Object.entries(STOCKS)) {
  await sleep(1200);
  const d = await dec(a).catch((e) => "err " + e.message);
  const amountIn = BigInt(Math.round(values[s] * 10 ** out.usdgDecimals));
  await sleep(800);
  const r = await fetch(`${KYBER}/routes?tokenIn=${USDG}&tokenOut=${a}&amountIn=${amountIn}`, { headers: { "x-client-id": "blindstock" } }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  const rs = r?.data?.routeSummary;
  out.stocks[s] = rs
    ? { decimals: d, inUsd: rs.amountInUsd, outUsd: rs.amountOutUsd, out: rs.amountOut, gasUsd: rs.gasUsd, hops: (rs.route || []).map((p) => p.map((h) => h.exchange).join(">")).join(" | ") }
    : { decimals: d, noRoute: r?.message || r?.error || JSON.stringify(r).slice(0, 160) };
}
console.log(JSON.stringify(out, null, 1));
