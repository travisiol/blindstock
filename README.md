# Blind Stock

A $10 box that opens on a real slice of a tokenized stock on Robinhood Chain. Giftable by link.

Not affiliated with Robinhood or any listed company. Not available in the US, UK, Canada or Switzerland.

| Folder | What |
|---|---|
| `site/` | The website (static HTML/JS, deployed on Vercel) and two Vercel functions: `api/geo` (country check) and `api/claim` (pays the network fee to open a gift) |
| `contracts/` | `BlindStockBoxes.sol` (Hardhat): rounds, payment in USDG, commit-reveal draw, delivery, gifts, refunds |
| `keeper/` | The bot that opens and closes rounds, reveals the seed, buys the drawn stock on KyberSwap and delivers it |

## How a box is drawn

1. Before any sale, a round publishes `keccak256(seed)`.
2. Each paid box gets a number.
3. When the round closes, the seed is revealed; the contract rejects any seed that does not match.
4. `roll = keccak256(seed, boxId) % 10000`: 0–7699 Common, 7700–9899 Rare, 9900–9999 Legendary. A second hash picks the stock within the tier.
5. The keeper can only deliver the drawn stock. If a box is not delivered in time, anyone can trigger its refund.

Anyone can recompute every box of a round:

```
cd keeper && npm install
ROBINHOOD_RPC_URL=https://rpc.mainnet.chain.robinhood.com BOXES_CONTRACT=0x… node verify.mjs <round>
```

## Develop

```
cd contracts && npm install && npx hardhat test
```

Keys never go in this repo: they live only in the environment of the keeper's server and of Vercel.
