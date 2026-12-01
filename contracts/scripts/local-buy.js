// Local demo: alice buys 3 boxes, bob buys 1 gift box (the gift key is printed, like the link would carry it).
const { ethers } = require("hardhat");
const d = require("../local-deploy.json");
async function main() {
  const [, , , alice, bob] = await ethers.getSigners();
  const boxes = await ethers.getContractAt("BlindStockBoxes", d.boxes);
  await (await boxes.connect(alice).buy(3, ethers.ZeroAddress)).wait();
  const k = ethers.Wallet.createRandom();
  await (await boxes.connect(bob).buy(1, k.address)).wait();
  require("fs").writeFileSync(require("path").join(__dirname, "..", "local-gift.json"), JSON.stringify({ privateKey: k.privateKey, address: k.address }));
  console.log("bought, next box id", (await boxes.nextBoxId()).toString());
}
main().catch((e) => { console.error(e); process.exit(1); });
