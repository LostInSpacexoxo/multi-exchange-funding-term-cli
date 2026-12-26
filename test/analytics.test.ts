import test from "node:test";
import assert from "node:assert/strict";
import { annualize, term, spreads, fixture, HOUR } from "../src/index.js";

test("normalizes interval fractions and rejects invalid intervals", () => {
  for (const n of [1, 4, 8])
    assert.equal(annualize(0.00001 * n, n).toFixed(2), "8.76");
  assert.throws(() => annualize(0.01, 0));
});
test("rolling windows exclude future and old observations, handle flat history", () => {
  const m = fixture("binance", "BTC/USDT");
  m.history = [0, 8, 24, 168, 720, -1].map((h, i) => ({
    time: m.asOf - h * HOUR,
    rate: 0.0001 * (i + 1),
  }));
  m.rate = 0.001;
  const row = term(m);
  assert.deepEqual(row.samples, [1, 2, 3, 4]);
  assert.equal(row.apr24h?.toFixed(3), "16.425");
  assert.equal(row.slope, "contango");
  assert.equal(row.extreme, true);
  m.history = [];
  assert.equal(term(m).apr8h, null);
  assert.equal(term(m).z30d, null);
});
test("aligns histories and ranks by signed short minus long", () => {
  const a = fixture("binance", "BTC/USDT"),
    b = fixture("bybit", "BTC/USDT");
  a.rate = 0;
  b.rate = 0.0001;
  a.hours = b.hours = 8;
  a.history = [0, 8, 16].map((h) => ({ time: a.asOf - h * HOUR, rate: 0 }));
  b.history = [0, 8, 24].map((h, i) => ({
    time: b.asOf - h * HOUR,
    rate: i * 0.0002,
  }));
  const [pair] = spreads([b, a]);
  assert.equal(pair.long, "binance");
  assert.equal(pair.percentile, 50);
  assert.equal(pair.samples, 2);
  assert.equal(pair.carryApr.toFixed(2), "10.95");
  assert.equal(term(a).z7d, null);
});

test("mixed intervals annualize equal economics equally and unmatched histories stay null", () => {
  const a = fixture("htx", "ETH/USDT");
  const b = fixture("binance", "ETH/USDT");
  a.history = [
    { time: a.asOf, rate: 0.0001, hours: 1 },
    { time: a.asOf - 4 * HOUR, rate: 0.0004, hours: 4 },
  ];
  assert.equal(term(a).z7d, null);
  b.history = [{ time: b.asOf - 8 * HOUR, rate: 0.0001 }];
  assert.equal(spreads([a, b])[0].percentile, null);
  assert.throws(() => spreads([a, a]));
  assert.throws(() => spreads([a, fixture("gateio", "BTC/USDT")]));
});
