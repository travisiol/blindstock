// Local end-to-end demo (hardhat node only): deploys test tokens + the contract, sets the published odds,
// and has two test buyers pay boxes (one normal, one gift). Writes the addresses for the keeper.
const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");
const U = (x) => ethers.parseUnits(String(x), 6);

async function main() {
  const [owner, keeper, treasury, alice, bob] = await ethers.getSigners();
  const T = await ethers.getContractFactory("MockToken");
  const usdg = await T.deploy("Global Dollar", "USDG", 6);
  const t = {};
  for (const s of ["SPY", "NVDA", "COIN", "ANT", "SPCX"]) t[s] = await T.deploy(s, s, 18);
  const C = await ethers.getContractFactory("BlindStockBoxes");
  const boxes = await C.deploy(usdg, owner.address, keeper.address, treasury.address, U(10));
  await boxes.setOdds([7700, 9900, 10000], [U("6.30"), U(15), U(100)], [[t.SPY.target], [t.NVDA.target, t.COIN.target], [t.ANT.target, t.SPCX.target]]);
  for (const w of [alice, bob]) { await usdg.mint(w.address, U(500)); await usdg.connect(w).approve(boxes, ethers.MaxUint256); }
  await usdg.mint(keeper.address, U(5000)); // the keeper's float to buy stock
  const out = { boxes: boxes.target, usdg: usdg.target, stocks: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.target])), keeper: keeper.address, alice: alice.address, bob: bob.address };
  fs.writeFileSync(path.join(__dirname, "..", "local-deploy.json"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out));
}
main().catch((e) => { console.error(e); process.exit(1); });
