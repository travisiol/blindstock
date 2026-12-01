// Local test only: opens the gift box like the gift page does. The gift key (from the link) signs
// "send box N to <recipient>", and a relayer (here the keeper account) submits it, so the recipient needs no gas.
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { boxesAbi, erc20Abi } from "./abi.mjs";

const d = JSON.parse(fs.readFileSync("../contracts/local-deploy.json", "utf8"));
const g = JSON.parse(fs.readFileSync("../contracts/local-gift.json", "utf8"));
const boxId = BigInt(process.argv[2] || "4");
const recipient = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc"; // hardhat test account #5, a fresh wallet
const pub = createPublicClient({ chain: hardhat, transport: http("http://127.0.0.1:8545") });
const giftKey = privateKeyToAccount(g.privateKey);
const digest = await pub.readContract({ address: d.boxes, abi: boxesAbi, functionName: "giftDigest", args: [boxId, recipient] });
const signature = await giftKey.signMessage({ message: { raw: digest } });
const relayer = createWalletClient({ account: privateKeyToAccount(process.env.RELAYER_KEY), chain: hardhat, transport: http("http://127.0.0.1:8545") });
const hash = await relayer.writeContract({ address: d.boxes, abi: boxesAbi, functionName: "claim", args: [boxId, recipient, signature] });
await pub.waitForTransactionReceipt({ hash });
const b = await pub.readContract({ address: d.boxes, abi: boxesAbi, functionName: "boxes", args: [boxId] });
const bal = await pub.readContract({ address: b[6], abi: erc20Abi, functionName: "balanceOf", args: [recipient] });
console.log(`gift box ${boxId} claimed for ${recipient}: owner ${b[1]}, holds ${formatUnits(bal, 18)} of ${b[6]}`);
