// Vercel function: the gift relay. It submits claim(boxId, to, signature) so the person who receives a gift
// needs no ETH for the network fee. The signature comes from the gift link key: the relay cannot change `to`.
// Env (Vercel only, never in the repo): RELAYER_KEY (a small hot wallet with a little ETH), BOXES_CONTRACT, ROBINHOOD_RPC_URL.
import { createPublicClient, createWalletClient, http, isAddress, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const BLOCKED = ["US", "GB", "CA", "CH"];
const abi = [{ type: "function", name: "claim", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "address" }, { type: "bytes" }], outputs: [] }];
const seen = new Map(); // light per-instance rate limit

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const country = (req.headers["x-vercel-ip-country"] || "").toUpperCase();
  if (BLOCKED.includes(country)) return res.status(451).json({ error: "not available in your country" });

  const key = process.env.RELAYER_KEY, contract = process.env.BOXES_CONTRACT;
  if (!key || !contract) return res.status(503).json({ error: "relay not configured" });
  const { boxId, to, signature } = req.body || {};
  if (!/^\d{1,12}$/.test(String(boxId)) || !isAddress(to || "") || !isHex(signature || "") || signature.length !== 132) {
    return res.status(400).json({ error: "bad request" });
  }
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0];
  const now = Date.now();
  if ((seen.get(ip) || 0) > now - 3000) return res.status(429).json({ error: "slow down" });
  seen.set(ip, now);

  const chain = { id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com"] } } };
  const transport = http(chain.rpcUrls.default.http[0], { fetchOptions: { headers: { "User-Agent": "blindstock-relay/0.1" } } });
  const account = privateKeyToAccount(key);
  const pub = createPublicClient({ chain, transport });
  try {
    // simulate first: a wrong signature or an opened box fails here and costs nothing
    const { request } = await pub.simulateContract({ account, address: contract, abi, functionName: "claim", args: [BigInt(boxId), to, signature] });
    const hash = await createWalletClient({ account, chain, transport }).writeContract(request);
    return res.status(200).json({ hash });
  } catch (e) {
    return res.status(400).json({ error: (e.shortMessage || "claim refused").slice(0, 120) });
  }
}
