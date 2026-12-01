// Gift link page. The link carries, after the #, the box id and the one-time gift key: the # part never reaches
// any server. The key signs "send box N to <your wallet>"; a relay submits it (no gas needed), or your wallet does.
import { createPublicClient, createWalletClient, custom, http, formatUnits } from "https://esm.sh/viem@2.21.54";
import { privateKeyToAccount } from "https://esm.sh/viem@2.21.54/accounts";
import { CONFIG } from "./config.js";
import { boxesAbi } from "./abi.js";

const $ = (s) => document.querySelector(s);
const chainHex = "0x" + CONFIG.chainId.toString(16);
const chain = { id: CONFIG.chainId, name: CONFIG.chainName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [CONFIG.rpc] } } };
const pub = createPublicClient({ chain, transport: http(CONFIG.rpc) });
const usd = (v) => "$" + Number(formatUnits(v, CONFIG.usdgDecimals)).toFixed(2);

const p = new URLSearchParams(location.hash.slice(1));
const boxId = /^\d+$/.test(p.get("b") || "") ? BigInt(p.get("b")) : null;
const key = /^0x[0-9a-fA-F]{64}$/.test(p.get("k") || "") ? p.get("k") : null;
const clean = (v, d) => (v || "").replace(/[<>]/g, "").slice(0, 14) || d;
$("#t-to").textContent = clean(p.get("to"), "you");
$("#t-from").textContent = clean(p.get("from"), "a friend");
// keep the key out of the address bar history once read
if (key) history.replaceState(null, "", location.pathname + "#b=" + p.get("b") + "&to=" + encodeURIComponent(clean(p.get("to"), "")) + "&from=" + encodeURIComponent(clean(p.get("from"), "")));

function say(t, bad = false) { const m = $("#msg"); m.textContent = t; m.hidden = !t; m.classList.toggle("bad", bad); }
const live = /^0x[0-9a-fA-F]{40}$/.test(CONFIG.contract);

async function state() {
  const [b, revealed, , tier, drawnToken, valueUsd] = await pub.readContract({ address: CONFIG.contract, abi: boxesAbi, functionName: "boxView", args: [boxId] });
  return { b, revealed, tier: Number(tier), drawnToken, valueUsd };
}

function showSlip(s) {
  const k = ["common", "rare", "legendary"][s.tier] || "common";
  const st = CONFIG.stocks[(s.b.token || s.drawnToken).toLowerCase()] || { t: "?", n: "" };
  const amt = s.b.amount ? Number(formatUnits(s.b.amount, 18)).toPrecision(3) + " " + st.t : st.n;
  $("#box").hidden = true;
  document.querySelector(".gtag").hidden = true;
  const r = $("#result");
  r.innerHTML = `<article class="slip${s.tier === 2 ? " leg" : ""}"><img class="s-img" src="../img/slip-${k}.webp" alt="" width="1122" height="1402"><div class="s-txt"><p class="s-cert">A real slice of</p><p class="tk"></p><p class="tks"></p><div class="s-foot"><p class="s-odds"><b>${["Common", "Rare", "Legendary"][s.tier]}</b><span>${["77 in 100", "22 in 100", "1 in 100"][s.tier]}</span></p><p class="worth"><span>worth</span><b>${usd(s.valueUsd)}</b></p></div></div></article>`;
  r.querySelector(".tk").textContent = st.t;
  r.querySelector(".tks").textContent = amt;
  r.hidden = false;
  say("");
  $("#title").textContent = "It's yours.";
  $("#lead").textContent = `${amt} is in your wallet on ${CONFIG.chainName}. Keep it, sell it, or send it on.`;
  $("#cta").innerHTML = `<a class="btn btn-primary" href="/"><span>Open your own box</span><i class="band" aria-hidden="true"></i></a>`;
}

async function follow(to) {
  for (let t = 0; t < 120; t++) {
    const s = await state().catch(() => null);
    if (s && s.b.owner.toLowerCase() === to.toLowerCase() && Number(s.b.status) === 2) return showSlip(s);
    if (s && s.revealed) say("Drawn. Your stock is on its way…");
    else say("Yours now. Waiting for the draw…");
    await new Promise((r) => setTimeout(r, 5000));
  }
  say("Still on its way. It will land in your wallet; you can close this page.");
}

// ------------------------------------------------------------------ wallets
const wallets = new Map();
window.addEventListener("eip6963:announceProvider", (e) => { const d = e.detail; if (d?.info?.uuid) wallets.set(d.info.uuid, d); });
window.dispatchEvent(new Event("eip6963:requestProvider"));

function pickWallet() {
  const list = $("#w-list");
  list.innerHTML = "";
  const found = [...wallets.values()];
  if (!found.length && window.ethereum) found.push({ info: { uuid: "injected", name: "Browser wallet" }, provider: window.ethereum });
  if (!found.length) {
    list.innerHTML = `<a class="w-opt" href="https://metamask.io/download/" target="_blank" rel="noopener"><i class="w-ico"></i><b>MetaMask</b><span>install ↗</span></a><a class="w-opt" href="https://rabby.io/" target="_blank" rel="noopener"><i class="w-ico"></i><b>Rabby</b><span>install ↗</span></a>`;
    say("No wallet in this browser. Install one, or open this link inside your wallet app's browser.");
  }
  for (const w of found) {
    const b = document.createElement("button");
    b.className = "w-opt";
    b.innerHTML = `${w.info.icon ? `<img src="${w.info.icon}" alt="" width="28" height="28">` : `<i class="w-ico"></i>`}<b></b><span>installed</span>`;
    b.querySelector("b").textContent = w.info.name;
    b.addEventListener("click", () => claimWith(w));
    list.appendChild(b);
  }
  list.hidden = false;
}

async function claimWith(w) {
  try {
    say("Check your wallet…");
    const [to] = await w.provider.request({ method: "eth_requestAccounts" });
    $("#w-list").hidden = true;
    const s = await state();
    if (s.b.owner !== "0x0000000000000000000000000000000000000000") {
      if (s.b.owner.toLowerCase() === to.toLowerCase()) return follow(to);
      return say("This box was already opened by another wallet.", true);
    }
    const digest = await pub.readContract({ address: CONFIG.contract, abi: boxesAbi, functionName: "giftDigest", args: [boxId, to] });
    const signature = await privateKeyToAccount(key).signMessage({ message: { raw: digest } });
    say("Opening…");
    // 1. the relay pays the network fee
    const r = await fetch(CONFIG.relay, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ boxId: String(boxId), to, signature }) }).catch(() => null);
    if (r?.status === 451) return say("Blind Stock is not available where you are (US, UK, Canada, Switzerland).", true);
    if (!r?.ok) {
      // 2. no relay: the wallet sends it (needs a little ETH on Robinhood Chain for the fee)
      const id = await w.provider.request({ method: "eth_chainId" });
      if (id?.toLowerCase() !== chainHex) await w.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] });
      const wc = createWalletClient({ account: to, chain, transport: custom(w.provider) });
      say("Confirm in your wallet (a tiny network fee in ETH).");
      const hash = await wc.writeContract({ address: CONFIG.contract, abi: boxesAbi, functionName: "claim", args: [boxId, to, signature] });
      await pub.waitForTransactionReceipt({ hash });
    }
    await follow(to);
  } catch (e) {
    say(e?.code === 4001 ? "You cancelled in your wallet. The box is still sealed for you." : (e?.shortMessage || e?.message || "Something went wrong.").slice(0, 180), true);
  }
}

// ------------------------------------------------------------------ start
(async () => {
  if (boxId == null || !key) { say("This link is incomplete. Ask the person who sent it to copy it again.", true); $("#open").disabled = true; return; }
  if (!live) { say("Boxes open soon."); $("#open").disabled = true; return; }
  const g = await fetch(CONFIG.geo, { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  if (g.blocked) { say("Blind Stock is not available where you are (US, UK, Canada, Switzerland).", true); $("#open").disabled = true; return; }
  const s = await state().catch(() => null);
  if (!s || Number(s.b.status) === 0) { say("This box does not exist.", true); $("#open").disabled = true; return; }
  if (privateKeyToAccount(key).address.toLowerCase() !== s.b.giftKey.toLowerCase()) { say("This link does not match the box.", true); $("#open").disabled = true; return; }
  if (Number(s.b.status) === 3) { say("This box was refunded to the person who sent it.", true); $("#open").disabled = true; return; }
  $("#open").addEventListener("click", () => { $("#open").hidden = true; pickWallet(); });
})();
