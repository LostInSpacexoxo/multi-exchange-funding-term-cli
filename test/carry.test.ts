import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import nock from "nock";
import {
  runCarry,
  planCarry,
  cancelOwned,
  fixture,
  fetchMarkets,
  term,
} from "../src/index.js";

nock.disableNetConnect();
const symbol = "BTC/USDT";
test("matches base increments and never rounds above budget", async () => {
  const a = fixture("okx", symbol),
    b = fixture("gateio", symbol);
  a.rules!.multiplier = 0.0003;
  b.rules!.multiplier = 0.0002;
  a.mark = 60000.001;
  const plan = planCarry([a, b], { notionalUsd: 100 });
  assert.deepEqual(
    plan.legs.map((x) => x.baseQty),
    ["0.0012", "0.0012"],
  );
  assert.equal(plan.legs[1].limit, "60000.01");
  assert.throws(() => planCarry([a, b], { notionalUsd: 1 }));
  for (const notionalUsd of [0, -1, NaN, Infinity, 101])
    await assert.rejects(runCarry(symbol, { notionalUsd, fixture: true }));
  await assert.rejects(
    runCarry(symbol, { notionalUsd: 100, fixture: true, live: true }),
    /cannot go live/,
  );
  await assert.rejects(
    runCarry(symbol, {
      notionalUsd: 100,
      longExchange: "okx",
      shortExchange: "okx",
      fixture: true,
    }),
  );
  const dry = await runCarry(symbol, { notionalUsd: 100, fixture: true });
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.legs.length, 2);
});
test("keeps spot-only Coinbase and isolates failing peers", async () => {
  nock(/https:\/\/.+/)
    .get("/api/v3/brokerage/market/products/BTC-USD")
    .reply(200, { price: "60000" });
  const [spot, bad] = await fetchMarkets(symbol, {
    exchanges: ["coinbase", "gateio"],
  });
  assert.equal(term(spot).spotOnly, true);
  assert.equal(spot.spot, 60000);
  assert.ok(bad.error);
  assert.equal(bad.rate, null);
  await assert.rejects(fetchMarkets("foo"));
  await assert.rejects(fetchMarkets(symbol, { exchanges: ["htx", "htx"] }));
});

function mockSession() {
  process.env.HOME = mkdtempSync(join(tmpdir(), "funding-"));
  const dir = join(process.env.HOME, ".multi-exchange-funding-term-cli");
  const path = join(dir, "orders.json");
  const o = {
    notionalUsd: 60,
    live: true,
    exchanges: ["binance", "bybit"] as const,
  };
  const mock = nock(/https:\/\/.+/).persist();
  mock.get(/premiumIndex/).reply(200, { markPrice: 10, lastFundingRate: 0 });
  mock.get(/fundingInfo/).reply(200, []);
  mock.get(/exchangeInfo/).reply(200, {
    symbols: [
      {
        symbol: "BTCUSDT",
        status: "TRADING",
        contractType: "PERPETUAL",
        filters: [
          { filterType: "PRICE_FILTER", tickSize: "0.01" },
          { filterType: "LOT_SIZE", stepSize: "1", minQty: "1" },
        ],
      },
    ],
  });
  mock.get(/market\/tickers/).reply(200, {
    retCode: 0,
    result: {
      list: [{ fundingRate: ".001", markPrice: 10, fundingIntervalHour: "8" }],
    },
  });
  mock.get(/instruments-info/).reply(200, {
    retCode: 0,
    result: {
      list: [
        {
          status: "Trading",
          priceFilter: { tickSize: ".01" },
          lotSizeFilter: { qtyStep: "1", minOrderQty: "1" },
        },
      ],
    },
  });
  for (const v of ["BINANCE", "BYBIT"])
    for (const k of ["API_KEY", "API_SECRET"])
      process.env[v + "_" + k] = randomBytes(32).toString("hex");
  return { mock, o, dir, path };
}
test("mock execution reserves caps, authenticates ownership and cancels by recorded ID only", async () => {
  const { mock, o, dir, path } = mockSession();
  delete process.env.BYBIT_API_SECRET;
  await assert.rejects(runCarry(symbol, o), /Missing BYBIT/);
  process.env.BYBIT_API_SECRET = randomBytes(32).toString("hex");
  mkdirSync(dir);
  const pending = {
    venue: "binance",
    instrument: "BTCUSDT",
    state: "pending",
    usd: 100,
    at: Date.now(),
  };
  writeFileSync(path, JSON.stringify(Array(4).fill(pending)));
  await assert.rejects(runCarry(symbol, o), /cap exceeded/);
  writeFileSync(path, JSON.stringify(Array(3).fill({ ...pending, usd: 1 })));
  await assert.rejects(runCarry(symbol, o), /cap exceeded/);
  writeFileSync(
    path,
    JSON.stringify(
      Array(4).fill({
        ...pending,
        state: "cancelled",
        id: "1",
        proof: "invalid",
      }),
    ),
  );
  await assert.rejects(runCarry(symbol, o), /cap exceeded/);
  writeFileSync(path, "[]");
  mock.post(/fapi.*order/).reply(200, { orderId: 101 });
  mock
    .post(/order\/create/)
    .reply(200, { retCode: 0, result: { orderId: "102" } });
  const result = await runCarry(symbol, o);
  assert.equal(result.mode, "live");
  const saved = readFileSync(path, "utf8");
  assert.ok(!saved.includes(process.env.BYBIT_API_SECRET));
  assert.equal((await cancelOwned()).orders.length, 2);
  writeFileSync(path, saved.replace('"101"', '"202"'));
  await assert.rejects(cancelOwned({ live: true }), /Ownership/);
  writeFileSync(path, saved);
  await assert.rejects(runCarry(symbol, o), /cap exceeded/);
  mock
    .delete(/order.*orderId=101/)
    .reply(200, { orderId: 101, status: "CANCELED" });
  const result2 = await cancelOwned({ live: true, exchange: "binance" });
  assert.equal(result2.orders[0].state, "cancelled");
  assert.deepEqual(
    (await cancelOwned()).orders.map((x) => x.id),
    ["102"],
  );
  assert.equal((await cancelOwned({ live: true })).orders[0].state, "open");
  writeFileSync(path, "broken");
  await assert.rejects(cancelOwned(), /journal/);
  nock.cleanAll();
});

test("failure of the second leg keeps the first ID and reserves the unknown order", async () => {
  const { mock, o, path } = mockSession();
  mock.post(/fapi.*order/).reply(200, { orderId: 301 });
  mock
    .post(/order\/create/)
    .reply(200, { retCode: 10001, retMsg: process.env.BYBIT_API_SECRET });
  const options = { ...o, notionalUsd: 40 };
  await assert.rejects(runCarry(symbol, options), {
    message:
      "Live order uncertain on bybit. Check fills and journal immediately. Earlier legs may be open.",
  });
  assert.ok(
    !readFileSync(path, "utf8").includes(process.env.BYBIT_API_SECRET!),
  );
  const preview = await cancelOwned();
  assert.deepEqual(
    preview.orders.map((x) => [x.id, x.state]),
    [
      ["301", "open"],
      [undefined, "pending"],
    ],
  );
  const pending = await cancelOwned({ live: true, exchange: "bybit" });
  assert.equal(pending.orders[0].state, "pending");
  nock.cleanAll();
});
