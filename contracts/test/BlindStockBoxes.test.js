const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const U = (x) => ethers.parseUnits(String(x), 6); // USDG, 6 decimals
const S = (x) => ethers.parseUnits(String(x), 18); // stock tokens, 18 decimals

// The draw, recomputed off-chain exactly as the site says: roll = keccak256(seed, box id) mod 10,000
const roll = (seed, id) => BigInt(ethers.solidityPackedKeccak256(["bytes32", "uint256"], [seed, id])) % 10000n;
const pick = (seed, id, n) => BigInt(ethers.solidityPackedKeccak256(["bytes32", "uint256", "string"], [seed, id, "pick"])) % BigInt(n);
const hashSeed = (seed) => ethers.solidityPackedKeccak256(["bytes32"], [seed]);

async function setup() {
  const [owner, keeper, treasury, alice, bob, carol, relayer] = await ethers.getSigners();
  const T = await ethers.getContractFactory("MockToken");
  const usdg = await T.deploy("Global Dollar", "USDG", 6);
  const spy = await T.deploy("SPY", "SPY", 18);
  const nvda = await T.deploy("NVDA", "NVDA", 18);
  const coin = await T.deploy("COIN", "COIN", 18);
  const ant = await T.deploy("ANT", "ANT", 18);
  const spcx = await T.deploy("SPCX", "SPCX", 18);
  const C = await ethers.getContractFactory("BlindStockBoxes");
  const boxes = await C.deploy(usdg, owner.address, keeper.address, treasury.address, U(10));
  await boxes.setOdds(
    [7700, 9900, 10000],
    [U("6.30"), U(15), U(100)],
    [[await spy.getAddress()], [await nvda.getAddress(), await coin.getAddress()], [await ant.getAddress(), await spcx.getAddress()]],
  );
  for (const w of [alice, bob, carol]) {
    await usdg.mint(w.address, U(1000));
    await usdg.connect(w).approve(boxes, ethers.MaxUint256);
  }
  const stocks = { spy, nvda, coin, ant, spcx };
  // the keeper holds plenty of every stock and lets the contract pull it
  for (const t of Object.values(stocks)) {
    await t.mint(keeper.address, S(1_000_000));
    await t.connect(keeper).approve(boxes, ethers.MaxUint256);
  }
  const byAddr = {};
  for (const t of Object.values(stocks)) byAddr[(await t.getAddress()).toLowerCase()] = t;
  return { owner, keeper, treasury, alice, bob, carol, relayer, usdg, boxes, stocks, byAddr };
}

describe("BlindStockBoxes", () => {
  it("runs a full round: commit, pay, close, reveal, the draw matches the site formula, delivery", async () => {
    const { keeper, treasury, alice, usdg, boxes, byAddr } = await setup();
    const seed1 = ethers.hexlify(ethers.randomBytes(32));
    await boxes.connect(keeper).rotate(hashSeed(seed1));

    await expect(boxes.connect(alice).buy(5, ethers.ZeroAddress)).to.emit(boxes, "BoxPaid");
    expect(await usdg.balanceOf(boxes)).to.equal(U(50)); // the price waits in the contract

    // revealing an open round is refused
    await expect(boxes.connect(keeper).reveal(1, seed1)).to.be.revertedWithCustomError(boxes, "RoundStillOpen");
    await boxes.connect(keeper).rotate(hashSeed(ethers.hexlify(ethers.randomBytes(32)))); // closes round 1, opens 2
    // a wrong seed is refused
    await expect(boxes.connect(keeper).reveal(1, ethers.ZeroHash)).to.be.revertedWithCustomError(boxes, "WrongSeed");
    await boxes.connect(keeper).reveal(1, seed1);

    const tiers = await boxes.tiersOf(1);
    for (let id = 1n; id <= 5n; id++) {
      const r = roll(seed1, id);
      expect(await boxes.rollOf(id)).to.equal(r);
      const tier = r < 7700n ? 0 : r < 9900n ? 1 : 2;
      const [t, token, value] = await boxes.drawOf(id);
      expect(t).to.equal(tier);
      const list = tiers[tier].tokens;
      expect(token).to.equal(list[Number(pick(seed1, id, list.length))]);
      expect(value).to.equal(tiers[tier].valueUsd);
      // the keeper delivers the drawn stock; it cannot choose another one
      const stock = byAddr[token.toLowerCase()];
      const before = await stock.balanceOf(alice.address);
      await expect(boxes.connect(keeper).fulfil(id, S("0.01"))).to.emit(boxes, "BoxDelivered");
      expect(await stock.balanceOf(alice.address)).to.equal(before + S("0.01"));
    }
    expect(await usdg.balanceOf(treasury.address)).to.equal(U(50)); // released only after delivery
    expect(await usdg.balanceOf(boxes)).to.equal(0n);
    await expect(boxes.connect(keeper).fulfil(1, S(1))).to.be.revertedWithCustomError(boxes, "NotSealed");
  });

  it("refuses keeper actions from anyone else and buying without an open round", async () => {
    const { alice, boxes } = await setup();
    await expect(boxes.connect(alice).buy(1, ethers.ZeroAddress)).to.be.revertedWithCustomError(boxes, "NoOpenRound");
    await expect(boxes.connect(alice).rotate(hashSeed(ethers.ZeroHash))).to.be.revertedWithCustomError(boxes, "NotKeeper");
    await expect(boxes.connect(alice).fulfil(1, 1)).to.be.revertedWithCustomError(boxes, "NotKeeper");
    await expect(boxes.connect(alice).setPrice(1)).to.be.revertedWithCustomError(boxes, "OwnableUnauthorizedAccount");
  });

  it("keeps the odds of a round even if the owner changes them later", async () => {
    const { keeper, alice, boxes, stocks } = await setup();
    const seed = ethers.hexlify(ethers.randomBytes(32));
    await boxes.connect(keeper).rotate(hashSeed(seed));
    await boxes.connect(alice).buy(1, ethers.ZeroAddress);
    await boxes.setOdds([10000], [U(1)], [[await stocks.spy.getAddress()]]);
    await boxes.connect(keeper).closeCurrent();
    await boxes.connect(keeper).reveal(1, seed);
    expect((await boxes.tiersOf(1)).length).to.equal(3);
  });

  it("sends a gift to whoever holds the link, before or after delivery", async () => {
    const { keeper, alice, bob, carol, relayer, boxes, byAddr } = await setup();
    const seed = ethers.hexlify(ethers.randomBytes(32));
    await boxes.connect(keeper).rotate(hashSeed(seed));
    const k1 = ethers.Wallet.createRandom(); // made in the buyer's browser, the private key goes in the link #fragment
    const k2 = ethers.Wallet.createRandom();
    await boxes.connect(alice).buy(1, k1.address); // box 1
    await boxes.connect(alice).buy(1, k2.address); // box 2

    // box 1 is claimed before the draw, by a relayer, for bob
    const sig1 = await k1.signMessage(ethers.getBytes(await boxes.giftDigest(1, bob.address)));
    // a signature for bob cannot be replayed for carol
    await expect(boxes.connect(relayer).claim(1, carol.address, sig1)).to.be.revertedWithCustomError(boxes, "BadSignature");
    await expect(boxes.connect(relayer).claim(1, bob.address, sig1)).to.emit(boxes, "GiftClaimed").withArgs(1, bob.address);
    await expect(boxes.connect(relayer).claim(1, bob.address, sig1)).to.be.revertedWithCustomError(boxes, "AlreadyClaimed");

    await boxes.connect(keeper).closeCurrent();
    await boxes.connect(keeper).reveal(1, seed);
    const [, t1] = await boxes.drawOf(1);
    await boxes.connect(keeper).fulfil(1, S("0.05"));
    expect(await byAddr[t1.toLowerCase()].balanceOf(bob.address)).to.be.gte(S("0.05"));

    // box 2 is delivered first: the stock waits in the contract, then goes to carol when she claims
    const [, t2] = await boxes.drawOf(2);
    await boxes.connect(keeper).fulfil(2, S("0.07"));
    expect(await boxes.heldForGifts(t2)).to.equal(S("0.07"));
    const sig2 = await k2.signMessage(ethers.getBytes(await boxes.giftDigest(2, carol.address)));
    const st = byAddr[t2.toLowerCase()];
    const before = await st.balanceOf(carol.address);
    await boxes.connect(carol).claim(2, carol.address, sig2);
    expect(await st.balanceOf(carol.address)).to.equal(before + S("0.07"));
    expect(await boxes.heldForGifts(t2)).to.equal(0n);
  });

  it("gives an unclaimed gift back to the payer after the expiry", async () => {
    const { keeper, alice, boxes, byAddr } = await setup();
    const seed = ethers.hexlify(ethers.randomBytes(32));
    await boxes.connect(keeper).rotate(hashSeed(seed));
    const k = ethers.Wallet.createRandom();
    await boxes.connect(alice).buy(1, k.address);
    await boxes.connect(keeper).closeCurrent();
    await boxes.connect(keeper).reveal(1, seed);
    const [, token] = await boxes.drawOf(1);
    await boxes.connect(keeper).fulfil(1, S("0.02"));
    await expect(boxes.expireGift(1)).to.be.revertedWithCustomError(boxes, "TooEarly");
    await time.increase(60 * 24 * 3600 + 1);
    const st = byAddr[token.toLowerCase()];
    const before = await st.balanceOf(alice.address);
    await boxes.expireGift(1);
    expect(await st.balanceOf(alice.address)).to.equal(before + S("0.02"));
  });

  it("refunds the price when the seed is not revealed in time, and only then", async () => {
    const { keeper, alice, usdg, boxes } = await setup();
    await boxes.connect(keeper).rotate(hashSeed(ethers.hexlify(ethers.randomBytes(32))));
    await boxes.connect(alice).buy(2, ethers.ZeroAddress);
    await expect(boxes.refund(1)).to.be.revertedWithCustomError(boxes, "TooEarly");
    await boxes.connect(keeper).closeCurrent();
    await expect(boxes.refund(1)).to.be.revertedWithCustomError(boxes, "TooEarly");
    await time.increase(6 * 3600 + 1);
    const before = await usdg.balanceOf(alice.address);
    await boxes.refund(1);
    await boxes.connect(alice).refund(2);
    expect(await usdg.balanceOf(alice.address)).to.equal(before + U(20));
    await expect(boxes.refund(1)).to.be.revertedWithCustomError(boxes, "NotSealed");
  });

  it("refunds when a round is never closed", async () => {
    const { keeper, alice, usdg, boxes } = await setup();
    await boxes.connect(keeper).rotate(hashSeed(ethers.hexlify(ethers.randomBytes(32))));
    await boxes.connect(alice).buy(1, ethers.ZeroAddress);
    await time.increase(30 * 3600 + 1);
    const before = await usdg.balanceOf(alice.address);
    await boxes.refund(1);
    expect(await usdg.balanceOf(alice.address)).to.equal(before + U(10));
  });

  it("with a price feed, refuses a delivery worth less than the tier, and anyone can deliver from the vault", async () => {
    const { owner, keeper, alice, bob, treasury, usdg, boxes, stocks, byAddr } = await setup();
    const F = await ethers.getContractFactory("MockFeed");
    // every stock at $250.00 (8 decimals, like Chainlink)
    for (const t of Object.values(stocks)) {
      const f = await F.deploy(8, 250_00000000n);
      await boxes.setPriceFeed(await t.getAddress(), await f.getAddress());
      await t.mint(await boxes.getAddress(), S(10)); // the vault
    }
    const seed = ethers.hexlify(ethers.randomBytes(32));
    await boxes.connect(keeper).rotate(hashSeed(seed));
    await boxes.connect(alice).buy(2, ethers.ZeroAddress);
    await boxes.connect(keeper).closeCurrent();
    await boxes.connect(keeper).reveal(1, seed);

    const [, , value] = await boxes.drawOf(1);
    // value (6 dec) / $250 -> amount (18 dec)
    const fair = (value * 10n ** 20n) / 250_00000000n * 10n ** 0n;
    await expect(boxes.connect(keeper).fulfil(1, fair / 2n)).to.be.revertedWithCustomError(boxes, "ValueTooLow");
    await boxes.connect(keeper).fulfil(1, fair);

    // box 2: nobody from the team needed, bob (a stranger) triggers it from the vault
    const [, token2, value2] = await boxes.drawOf(2);
    const st = byAddr[token2.toLowerCase()];
    const before = await st.balanceOf(alice.address);
    await boxes.connect(bob).deliverFromVault(2);
    const got = (await st.balanceOf(alice.address)) - before;
    expect(got).to.be.gte((value2 * 10n ** 20n) / 250_00000000n);
    expect(await usdg.balanceOf(treasury.address)).to.equal(U(20));

    // the owner can take stock out of the vault, never the box money
    await expect(boxes.withdrawVault(await usdg.getAddress(), owner.address, 1)).to.be.revertedWithCustomError(boxes, "BadAmount");
    await expect(boxes.withdrawVault(await stocks.spy.getAddress(), owner.address, S(1000))).to.be.revertedWithCustomError(boxes, "VaultTooLow");
  });

  it("a stale price feed blocks vault deliveries", async () => {
    const { keeper, alice, boxes, stocks } = await setup();
    const F = await ethers.getContractFactory("MockFeed");
    for (const t of Object.values(stocks)) {
      const f = await F.deploy(8, 100_00000000n);
      await f.set(100_00000000n, 1); // updated in 1970
      await boxes.setPriceFeed(await t.getAddress(), await f.getAddress());
      await t.mint(await boxes.getAddress(), S(10));
    }
    const seed = ethers.hexlify(ethers.randomBytes(32));
    await boxes.connect(keeper).rotate(hashSeed(seed));
    await boxes.connect(alice).buy(1, ethers.ZeroAddress);
    await boxes.connect(keeper).closeCurrent();
    await boxes.connect(keeper).reveal(1, seed);
    await expect(boxes.deliverFromVault(1)).to.be.revertedWithCustomError(boxes, "StalePrice");
  });

  it("the published odds hold over many draws (77 / 22 / 1 in 100)", async () => {
    const seed = ethers.hexlify(ethers.randomBytes(32));
    const n = 20000;
    const c = [0, 0, 0];
    for (let i = 1; i <= n; i++) {
      const r = roll(seed, BigInt(i));
      c[r < 7700n ? 0 : r < 9900n ? 1 : 2]++;
    }
    expect(Math.abs(c[0] / n - 0.77)).to.be.lt(0.015);
    expect(Math.abs(c[1] / n - 0.22)).to.be.lt(0.015);
    expect(Math.abs(c[2] / n - 0.01)).to.be.lt(0.004);
  });
});
