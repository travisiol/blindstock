// Deploys BlindStockBoxes on Robinhood Chain with the published odds. NOT RUN YET: the owner decides when.
//   DEPLOYER_KEY=0x… OWNER=0x… KEEPER=0x… npx hardhat run scripts/deploy-robinhood.js --network robinhood
// OWNER should be a multisig or a hardware wallet; KEEPER is the hot wallet of the keeper.
// TREASURY receives box prices; it defaults to KEEPER (owner's choice, 1 Dec 2026): the keeper refills itself at each
// delivery and the margin builds up there, to be swept by hand. Set TREASURY=0x… to send prices elsewhere.
// Optional: FEEDS='{"0x117c…":"0xFeed…"}' (Chainlink USD feed per stock) to enable the value check and vault deliveries.
const { ethers } = require("hardhat");

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const STOCK = {
  SPY: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C",
  NVDA: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
  COIN: "0x6330D8C3178a418788dF01a47479c0ce7CCF450b",
  ANT: "0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373",
  SPCX: "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
};
const U = (x) => ethers.parseUnits(String(x), 6);

async function main() {
  const { OWNER, KEEPER } = process.env;
  const TREASURY = process.env.TREASURY || KEEPER;
  for (const [k, v] of Object.entries({ OWNER, KEEPER, TREASURY })) if (!ethers.isAddress(v || "")) throw new Error(`${k} is missing`);
  const net = await ethers.provider.getNetwork();
  if (net.chainId !== 4663n) throw new Error(`wrong chain ${net.chainId}`);
  const [deployer] = await ethers.getSigners();
  console.log("deployer", deployer.address, "| keeper", KEEPER, "| treasury", TREASURY);

  const C = await ethers.getContractFactory("BlindStockBoxes");
  // price 10 USDG; the owner is the deployer for the setup, then handed to OWNER (two steps)
  const boxes = await C.deploy(USDG, deployer.address, KEEPER, TREASURY, U(10));
  await boxes.waitForDeployment();
  console.log("BlindStockBoxes", boxes.target);

  // the published table: 77 / 22 / 1 in 100 -> $6.30 / $15 / $100 (average $9.15 for $10) — to be confirmed by the owner
  await (await boxes.setOdds([7700, 9900, 10000], [U("6.30"), U(15), U(100)], [[STOCK.SPY], [STOCK.NVDA, STOCK.COIN], [STOCK.ANT, STOCK.SPCX]])).wait();
  const feeds = JSON.parse(process.env.FEEDS || "{}");
  for (const [token, feed] of Object.entries(feeds)) await (await boxes.setPriceFeed(token, feed)).wait();
  if (OWNER.toLowerCase() !== deployer.address.toLowerCase()) {
    await (await boxes.transferOwnership(OWNER)).wait();
    console.log("ownership offered to", OWNER, "- OWNER must call acceptOwnership()");
  }
  console.log("next: put this address in site/js/config.js (contract) and in the keeper env (BOXES_CONTRACT)");
}

main().catch((e) => { console.error(e); process.exit(1); });
