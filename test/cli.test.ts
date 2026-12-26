import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { csv } from "../src/index.js";

function cli(...args: string[]) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "src/cli.ts", ...args],
    { encoding: "utf8" },
  );
}
test("quotes spreadsheet cells and escapes formulas while keeping numbers numeric", () => {
  for (const value of [
    "=SUM(A1)",
    "+4",
    "-2",
    "@name",
    "  =2",
    "\tvalue",
    "\nvalue",
    "\rvalue",
    "＋2",
  ]) {
    assert.equal(
      csv([{ venue: value, apr: -3 }]),
      '"venue","apr"\r\n"\'' + value + '",-3',
    );
  }
  assert.equal(csv([{ "=a": 'a,"b"' }]), '"\'=a"\r\n"a,""b"""');
});
test("term table, JSON and CSV keep limitations visible", () => {
  const args = ["term", "--symbol", "ETH/USDT", "--fixture"];
  const json = cli(...args, "--json");
  assert.equal(json.status, 0, json.stderr);
  const rows = JSON.parse(json.stdout);
  assert.equal(rows.length, 10);
  assert.equal(rows[2].spotOnly, true);
  assert.equal(rows[5].coverage, "partial");
  assert.ok(rows.every((r: { fixture: boolean }) => r.fixture));
  const table = cli(...args, "--table");
  assert.match(table.stdout, /Spot only/);
  const csv = cli(...args, "--exchanges", "htx,okx", "--csv");
  assert.equal(csv.stdout.trim().split("\n").length, 3);
  assert.match(csv.stdout, /"z30d"/);
  assert.equal(cli(...args, "--csv", "--table").status, 1);
});
test("spreads rank all unordered pairs, excluding spot", () => {
  const result = cli("spreads", "--symbol", "BTC/USDT", "--fixture", "--json");
  const { pairs } = JSON.parse(result.stdout);
  assert.equal(pairs.length, 36);
  assert.equal(pairs[0].long, "gateio");
  assert.equal(pairs[0].short, "bitget");
  assert.equal(pairs[0].extreme, true);
});
test("plans stay offline, reject live fixture with builder notice", () => {
  const args = [
    "plan-carry",
    "--symbol",
    "SOL/USDT",
    "--fixture",
    "--notional-usd",
    "100",
    "--long-exchange",
    "binance",
    "--short-exchange",
    "bybit",
  ];
  const plan = JSON.parse(cli(...args).stdout);
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.legs[0].order.payload.side, "BUY");
  assert.equal(plan.legs[1].order.payload.side, "Sell");
  const live = cli(...args, "--live");
  assert.equal(live.status, 1);
  assert.match(live.stderr, /SIEBLY.*0\.1%/);
  assert.match(live.stderr, /cannot go live/);
});

test("live preflight rejects missing keys before public requests", () => {
  const env = { ...process.env };
  delete env.BINANCE_API_KEY;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli.ts",
      "plan-carry",
      "--symbol",
      "BTC/USDT",
      "--notional-usd",
      "100",
      "--exchanges",
      "binance,bybit",
      "--live",
    ],
    { encoding: "utf8", env },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing BINANCE_API_KEY/);
});
