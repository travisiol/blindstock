// Blind Stock — wallet, buying, gift links. Plain ES module, viem from a CDN, no build step.
// Wallets are found with EIP-6963 (every installed browser wallet announces itself), with window.ethereum as fallback.
import {
  createPublicClient, createWalletClient, custom, http, formatUnits, decodeEventLog, maxUint256,
} from "https://esm.sh/viem@2.21.54";
import { generatePrivateKey, privateKeyToAccount } from "https://esm.sh/viem@2.21.54/accounts";
import { CONFIG } from "./config.js";
import { boxesAbi, erc20Abi } from "./abi.js";

const $ = (s, r = document) => r.querySelector(s);
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
const usd = (v) => "$" + Number(formatUnits(v, CONFIG.usdgDecimals)).toFixed(2);
const chainHex = "0x" + CONFIG.chainId.toString(16);
const chain = {
  id: CONFIG.chainId, name: CONFIG.chainName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [CONFIG.rpc] } },
};
const pub = createPublicClient({ chain, transport: http(CONFIG.rpc) });
const live = () => /^0x[0-9a-fA-F]{40}$/.test(CONFIG.contract);

const S = { providers: new Map(), provider: null, info: null, account: null, onChain: false, geo: null, qty: 1, pending: null };

// ------------------------------------------------------------------ country (bought and opened outside 4 countries)
async function geo() {
  if (S.geo) return S.geo;
  try {
    const r = await fetch(CONFIG.geo, { cache: "no-store" });
    S.geo = r.ok ? await r.json() : { country: null, blocked: false };
  } catch { S.geo = { country: null, blocked: false }; }
  return S.geo;
}

// ------------------------------------------------------------------ wallet discovery (EIP-6963)
window.addEventListener("eip6963:announceProvider", (e) => {
  const { info, provider } = e.detail || {};
  if (info?.uuid && provider) { S.providers.set(info.uuid, { info, provider }); renderPick(); }
});
window.dispatchEvent(new Event("eip6963:requestProvider"));

const INSTALL = [
  { name: "MetaMask", url: "https://metamask.io/download/" },
  { name: "Rabby", url: "https://rabby.io/" },
  { name: "Coinbase Wallet", url: "https://www.coinbase.com/wallet/downloads" },
];

function renderPick() {
  const list = $("#w-list");
  if (!list) return;
  const found = [...S.providers.values()];
  if (!found.length && window.ethereum) found.push({ info: { uuid: "injected", name: "Browser wallet", icon: "" }, provider: window.ethereum });
  list.innerHTML = "";
  for (const w of found) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "w-opt";
    b.innerHTML = `${w.info.icon ? `<img src="${w.info.icon}" alt="" width="28" height="28">` : `<i class="w-ico" aria-hidden="true"></i>`}<b></b><span>installed</span>`;
    b.querySelector("b").textContent = w.info.name;
    b.addEventListener("click", () => connect(w));
    list.appendChild(b);
  }
  if (!found.length) {
    for (const w of INSTALL) {
      const a = document.createElement("a");
      a.className = "w-opt"; a.href = w.url; a.target = "_blank"; a.rel = "noopener";
      a.innerHTML = `<i class="w-ico" aria-hidden="true"></i><b></b><span>install ↗</span>`;
      a.querySelector("b").textContent = w.name;
      list.appendChild(a);
    }
    $("#w-none").hidden = false;
  } else $("#w-none").hidden = true;
}

// ------------------------------------------------------------------ connect / network
async function connect(w) {
  const g = await geo();
  if (g.blocked) return say("w-msg", "Blind Stock is not available where you are (US, UK, Canada, Switzerland).", true);
  try {
    say("w-msg", "Check your wallet…");
    const accs = await w.provider.request({ method: "eth_requestAccounts" });
    S.provider = w.provider; S.info = w.info; S.account = accs[0];
    w.provider.on?.("accountsChanged", (a) => { S.account = a[0] || null; S.account ? refresh() : step("pick"); });
    w.provider.on?.("chainChanged", () => refresh());
    try { localStorage.setItem("bs-wallet", w.info.rdns || w.info.name); } catch {}
    say("w-msg", "");
    document.querySelectorAll(".btn-quiet").forEach((b) => (b.textContent = short(S.account)));
    await refresh();
    if (S.pending === "gift") return giftStep();
    step("buy");
  } catch (e) { say("w-msg", e?.code === 4001 ? "You closed the request. Nothing was connected." : "The wallet did not answer. Try again.", true); }
}

async function ensureChain() {
  const id = await S.provider.request({ method: "eth_chainId" });
  if (id?.toLowerCase() === chainHex) return true;
  try {
    await S.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] });
  } catch (e) {
    if (e?.code !== 4902) throw e;
    await S.provider.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: chainHex, chainName: CONFIG.chainName, nativeCurrency: chain.nativeCurrency, rpcUrls: [CONFIG.rpc], blockExplorerUrls: [CONFIG.explorer] }],
    });
  }
  return true;
}

async function refresh() {
  if (!S.account) return;
  $("#w-addr").textContent = short(S.account);
  if (S.info?.icon) { $("#w-icon").src = S.info.icon; $("#w-icon").hidden = false; }
  const id = await S.provider.request({ method: "eth_chainId" }).catch(() => null);
  S.onChain = id?.toLowerCase() === chainHex;
  $("#w-net").textContent = S.onChain ? CONFIG.chainName : "Wrong network";
  $("#w-net").classList.toggle("bad", !S.onChain);
  $("#w-switch").hidden = S.onChain;
  const bal = await pub.readContract({ address: CONFIG.usdg, abi: erc20Abi, functionName: "balanceOf", args: [S.account] }).catch(() => null);
  $("#w-bal").textContent = bal == null ? "" : `${usd(bal)} USDG in this wallet`;
  S.balance = bal;
  renderQty();
}

// ------------------------------------------------------------------ buying
function renderQty() {
  $("#q-n").textContent = S.qty;
  const total = CONFIG.price * S.qty;
  $("#w-pay .price").textContent = "$" + total;
  $("#w-pay > span:first-child").textContent = S.qty > 1 ? `Open ${S.qty} boxes` : "Open a box";
}

async function wallet() {
  await ensureChain();
  return createWalletClient({ account: S.account, chain, transport: custom(S.provider) });
}

async function payBoxes(count, giftKey = "0x0000000000000000000000000000000000000000") {
  if (!live()) throw Object.assign(new Error("soon"), { soon: true });
  const g = await geo();
  if (g.blocked) throw new Error("Blind Stock is not available where you are.");
  const w = await wallet();
  const price = await pub.readContract({ address: CONFIG.contract, abi: boxesAbi, functionName: "price" });
  const cost = price * BigInt(count);
  const bal = await pub.readContract({ address: CONFIG.usdg, abi: erc20Abi, functionName: "balanceOf", args: [S.account] });
  if (bal < cost) throw new Error(`You need ${usd(cost)} USDG on ${CONFIG.chainName}. This wallet holds ${usd(bal)}.`);
  const allowance = await pub.readContract({ address: CONFIG.usdg, abi: erc20Abi, functionName: "allowance", args: [S.account, CONFIG.contract] });
  if (allowance < cost) {
    say("w-msg", "1 of 2 · allow USDG in your wallet");
    const h = await w.writeContract({ address: CONFIG.usdg, abi: erc20Abi, functionName: "approve", args: [CONFIG.contract, maxUint256] });
    await pub.waitForTransactionReceipt({ hash: h });
  }
  say("w-msg", allowance < cost ? "2 of 2 · pay the box in your wallet" : "Pay the box in your wallet");
  const hash = await w.writeContract({ address: CONFIG.contract, abi: boxesAbi, functionName: "buy", args: [BigInt(count), giftKey] });
  const rc = await pub.waitForTransactionReceipt({ hash });
  const ids = [];
  for (const l of rc.logs) {
    try { const ev = decodeEventLog({ abi: boxesAbi, data: l.data, topics: l.topics }); if (ev.eventName === "BoxPaid") ids.push(ev.args.boxId); } catch {}
  }
  return { ids, hash };
}

async function buy() {
  const btn = $("#w-pay");
  btn.disabled = true;
  try {
    const { ids } = await payBoxes(S.qty);
    say("w-msg", "");
    step("wait");
    watch(ids);
  } catch (e) { say("w-msg", e.soon ? "Boxes open soon. Nothing was paid." : niceErr(e), !e.soon); }
  finally { btn.disabled = false; }
}

const niceErr = (e) => (e?.code === 4001 || /rejected|denied/i.test(e?.message || "") ? "You cancelled in your wallet. Nothing was paid." : (e?.shortMessage || e?.message || "Something went wrong.").slice(0, 180));

// ------------------------------------------------------------------ the wait and the reveal
async function boxState(id) {
  const [b, revealed, roll, tier, drawnToken, valueUsd] = await pub.readContract({ address: CONFIG.contract, abi: boxesAbi, functionName: "boxView", args: [id] });
  return { status: Number(b.status), token: b.token, amount: b.amount, owner: b.owner, revealed, roll, tier: Number(tier), drawnToken, valueUsd };
}

function slipHtml(s) {
  const k = ["common", "rare", "legendary"][s.tier] || "common";
  const name = ["Common", "Rare", "Legendary"][s.tier];
  const odds = ["77 in 100", "22 in 100", "1 in 100"][s.tier];
  const st = CONFIG.stocks[(s.token || s.drawnToken || "").toLowerCase()] || { t: "?", n: "" };
  const amt = s.amount ? Number(formatUnits(s.amount, 18)).toPrecision(3) + " " + st.t : st.n;
  return `<article class="slip${s.tier === 2 ? " leg" : ""}"><img class="s-img" src="img/slip-${k}.webp" alt="" width="1122" height="1402"><div class="s-txt"><p class="s-cert">A real slice of</p><p class="tk">${st.t}</p><p class="tks">${amt}</p><div class="s-foot"><p class="s-odds"><b>${name}</b><span>${odds}</span></p><p class="worth"><span>worth</span><b>${usd(s.valueUsd)}</b></p></div></div></article>`;
}

async function watch(ids) {
  const box = $("#w-wait");
  box.querySelector("h3").textContent = "Sealed.";
  $("#w-after").hidden = true;
  box.querySelector(".w-ids").textContent = ids.length > 1 ? `Boxes #${ids[0]}–#${ids[ids.length - 1]}` : `Box #${ids[0]}`;
  const out = $("#w-result");
  out.innerHTML = "";
  const left = new Set(ids.map(String));
  for (let t = 0; t < 120 && left.size; t++) {
    for (const id of [...left]) {
      const s = await boxState(BigInt(id)).catch(() => null);
      if (!s) continue;
      if (s.status === 2) {
        left.delete(id);
        out.insertAdjacentHTML("beforeend", slipHtml(s));
        box.querySelector(".w-state").textContent = left.size ? "Opening the others…" : "It's yours. Check your wallet.";
      } else if (s.revealed) box.querySelector(".w-state").textContent = "Drawn. Buying your stock…";
    }
    if (left.size) await new Promise((r) => setTimeout(r, 5000));
  }
  if (left.size) { box.querySelector(".w-state").textContent = "Still sealed. It will land in your wallet; you can close this."; return; }
  box.querySelector("h3").textContent = "Opened.";
  const got = [...out.querySelectorAll(".slip")].map((el) => el.querySelector(".tks").textContent + " (" + el.querySelector(".worth b").textContent + ")");
  const text = `I opened ${got.length > 1 ? got.length + " Blind Stock boxes" : "a Blind Stock box"}: ${got.join(", ")}. A real stock, sealed in a box.`;
  $("#w-share").href = "https://x.com/intent/post?text=" + encodeURIComponent(text) + "&url=" + encodeURIComponent(CONFIG.site);
  $("#w-after").hidden = false;
}

// ------------------------------------------------------------------ gifts
async function giftStep() {
  S.pending = null;
  $("#dlg-wallet").close();
  const d = $("#dlg-gift");
  if (!d.open) d.showModal();
  await sealGift();
}

async function sealGift() {
  const btn = $("#g-seal");
  if (!S.account) { S.pending = "gift"; $("#dlg-gift").close(); openWallet(); return; }
  btn.disabled = true;
  try {
    const key = generatePrivateKey(); // made here, never sent anywhere: it only travels inside the link
    const acct = privateKeyToAccount(key);
    say("g-msg", "Pay the gift box in your wallet");
    const { ids } = await payBoxes(1, acct.address);
    const to = $("#g-to").value.trim().slice(0, 14), from = $("#g-from").value.trim().slice(0, 14);
    const frag = new URLSearchParams({ b: String(ids[0]), k: key, to, from });
    const link = `${location.origin}/open/#${frag}`;
    $("#g-link").value = link;
    $("#g-done").hidden = false;
    btn.closest(".cta").hidden = true; // one link per box: no second payment by mistake
    say("g-msg", "Sealed. Copy the link and send it: whoever opens it gets the box.");
  } catch (e) { say("g-msg", e.soon ? "Boxes open soon. Nothing was paid." : niceErr(e), !e.soon); }
  finally { btn.disabled = false; }
}

// ------------------------------------------------------------------ ui helpers
function step(name) {
  document.querySelectorAll("#dlg-wallet .w-step").forEach((s) => (s.hidden = s.dataset.step !== name));
}
function say(id, text, bad = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text; el.hidden = !text; el.classList.toggle("bad", bad);
}
function openWallet() {
  const d = $("#dlg-wallet");
  say("w-msg", "");
  step(S.account ? "buy" : "pick");
  if (S.account) refresh(); else { window.dispatchEvent(new Event("eip6963:requestProvider")); renderPick(); }
  if (!d.open) d.showModal();
  geo().then((g) => { if (g.blocked) say("w-msg", "Blind Stock is not available where you are (US, UK, Canada, Switzerland).", true); });
}

// ------------------------------------------------------------------ wiring
document.querySelectorAll('a[href="#buy"], .btn-quiet').forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openWallet(); }));
$("#w-switch")?.addEventListener("click", async () => { try { await ensureChain(); await refresh(); } catch (e) { say("w-msg", niceErr(e), true); } });
$("#q-minus")?.addEventListener("click", () => { S.qty = Math.max(1, S.qty - 1); renderQty(); });
$("#q-plus")?.addEventListener("click", () => { S.qty = Math.min(CONFIG.maxPerTx, S.qty + 1); renderQty(); });
$("#w-pay")?.addEventListener("click", buy);
$("#w-again")?.addEventListener("click", () => { step("buy"); refresh(); });
$("#w-out")?.addEventListener("click", () => { S.account = null; S.provider = null; document.querySelectorAll(".btn-quiet").forEach((b) => (b.textContent = "Connect wallet")); step("pick"); renderPick(); });
$("#g-seal")?.addEventListener("click", sealGift);
// a new gift starts clean (a sealed link is shown once, then a new key is made for the next box)
document.querySelectorAll('.btn[href="#gift"]').forEach((b) => b.addEventListener("click", () => { $("#g-done").hidden = true; $("#g-seal").closest(".cta").hidden = false; say("g-msg", ""); $("#g-copy").textContent = "Copy"; }));
$("#g-copy")?.addEventListener("click", async () => { const v = $("#g-link").value; try { await navigator.clipboard.writeText(v); $("#g-copy").textContent = "Copied"; } catch { $("#g-link").select(); } });
renderPick();
window.__bs = { S, CONFIG, openWallet }; // for debugging in the console
