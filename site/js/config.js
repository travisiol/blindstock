// Blind Stock — public settings of the site. Nothing secret here (no key, no treasury address).
// `contract` stays empty until the owner deploys: the site then shows "Boxes open soon" after connecting.
export const CONFIG = {
  chainId: 4663,
  chainName: "Robinhood Chain",
  rpc: "https://rpc.mainnet.chain.robinhood.com",
  explorer: "https://robinhoodchain.blockscout.com", // official Blockscout explorer (checked 1 Dec 2026)
  contract: "",
  usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  usdgDecimals: 6,
  price: 10, // USD, shown before the contract can be read
  maxPerTx: 5,
  stocks: {
    "0x117cc2133c37b721f49de2a7a74833232b3b4c0c": { t: "SPY", n: "S&P 500 tracker" },
    "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec": { t: "NVDA", n: "NVIDIA" },
    "0x6330d8c3178a418788df01a47479c0ce7ccf450b": { t: "COIN", n: "Coinbase" },
    "0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373": { t: "ANT", n: "Anthropic" },
    "0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea": { t: "SPCX", n: "SpaceX" },
  },
  blocked: ["US", "GB", "CA", "CH"],
  geo: "/api/geo",
  relay: "/api/claim",
  site: "https://blindstock.fun",
};

// Local tests only: localStorage "bs-dev" = {"contract":"0x…","chainId":31337,"rpc":"http://127.0.0.1:8545","stocks":{…}}
try {
  const dev = JSON.parse(localStorage.getItem("bs-dev") || "null");
  if (dev && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) Object.assign(CONFIG, dev, { dev: true });
} catch {}
