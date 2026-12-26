import { test } from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { fetchMarkets, HOUR, term } from "../src/index.js";

nock.disableNetConnect();
test("keyless SDK adapters normalize native symbols, intervals and timestamps", async () => {
  const now = Date.now() - 60000,
    iso = new Date(now).toISOString();
  const rate = 0.0001;
  const api = nock(/https:\/\/.+/, {
    badheaders: [
      "authorization",
      "key",
      "authent",
      "kc-api-key",
      "x-mbx-apikey",
      "x-bapi-api-key",
      "ok-access-key",
      "access-key",
    ],
  });
  const routes: [RegExp, object][] = [
    [
      /futures\/usdt\/contracts\/BTC_USDT/,
      { mark_price: "100", funding_rate: rate, funding_interval: 28800 },
    ],
    [/futures\/usdt\/funding_rate/, [{ t: Math.floor(now / 1000), r: rate }]],
    [
      /contracts\/XBTUSDTM/,
      {
        code: "200000",
        data: {
          fundingFeeRate: rate,
          markPrice: 100,
          currentFundingRateGranularity: 8 * HOUR,
        },
      },
    ],
    [
      /contract\/funding-rates/,
      { code: "200000", data: [{ fundingRate: rate, timepoint: now }] },
    ],
    [
      /market\/products\/BTC-PERP-INTX/,
      {
        price: "100",
        future_product_details: { perpetual_details: { funding_rate: rate } },
      },
    ],
    [/market\/products\/BTC-USD/, { price: "99" }],
    [
      /instruments\/BTC-PERP\/funding/,
      { results: [{ funding_rate: rate, event_time: iso }] },
    ],
    [
      /tickers\/PF_XBTUSD/,
      {
        result: "success",
        ticker: { markPrice: 100, relativeFundingRate: rate },
      },
    ],
    [
      /historical-funding-rates/,
      {
        result: "success",
        rates: [{ relativeFundingRate: rate, timestamp: iso }],
      },
    ],
    [
      /swap_funding_rate/,
      {
        status: "ok",
        data: {
          funding_rate: rate,
          funding_time: now,
          next_funding_time: now + 4 * HOUR,
        },
      },
    ],
    [
      /swap_historical_funding_rate/,
      {
        status: "ok",
        data: { data: [{ funding_time: now, funding_rate: rate }] },
      },
    ],
    [/linear_swap_mark_price_kline/, { status: "ok", data: [{ close: 100 }] }],
    [/premiumIndex/, { lastFundingRate: rate, markPrice: "100" }],
    [/fundingInfo/, []],
    [/\/v1\/fundingRate/, [{ fundingTime: now, fundingRate: rate }]],
    [
      /market\/tickers/,
      {
        retCode: 0,
        result: {
          list: [
            { fundingRate: rate, fundingIntervalHour: "8", markPrice: 100 },
          ],
        },
      },
    ],
    [
      /market\/funding\/history/,
      {
        retCode: 0,
        result: { list: [{ fundingRateTimestamp: now, fundingRate: rate }] },
      },
    ],
    [
      /public\/funding-rate-history/,
      { code: "0", msg: "", data: [{ realizedRate: rate, fundingTime: now }] },
    ],
    [
      /public\/funding-rate/,
      {
        code: "0",
        msg: "",
        data: [
          {
            fundingRate: rate,
            fundingTime: now,
            nextFundingTime: now + 8 * HOUR,
          },
        ],
      },
    ],
    [/public\/mark-price/, { code: "0", msg: "", data: [{ markPx: 100 }] }],
    [/mix\/market\/ticker/, { code: "00000", data: [{ markPrice: "100" }] }],
    [
      /market\/current-fund-rate/,
      {
        code: "00000",
        data: [{ fundingRate: rate, fundingRateInterval: "8" }],
      },
    ],
    [
      /market\/history-fund-rate/,
      { code: "00000", data: [{ fundingRate: rate, fundingTime: now }] },
    ],
  ];
  for (const [path, body] of routes) api.get(path).reply(200, body);
  api
    .post("/info", { type: "metaAndAssetCtxs" })
    .reply(200, [
      { universe: [{ name: "BTC", szDecimals: 5 }] },
      [{ funding: rate, markPx: "100" }],
    ]);
  api
    .post("/info", { type: "allPerpMetas" })
    .reply(200, [{ universe: [{ name: "BTC", szDecimals: 5 }] }]);
  api
    .post("/info", { type: "spotMeta" })
    .reply(200, { tokens: [], universe: [] });
  api.post("/info", { type: "perpDexs" }).reply(200, [null]);
  api
    .post("/info", /fundingHistory/)
    .reply(200, [{ time: now, fundingRate: rate }]);
  const markets = await fetchMarkets("BTC/USDT");
  for (const m of markets) {
    assert.equal(m.rate, rate, m.venue + " current");
    assert.equal(m.mark, 100, m.venue + " price");
    assert.equal(m.history.length, 1, m.venue + " history");
    assert.equal(term(m).apr8h, term(m).currentApr);
  }
  assert.deepEqual(
    markets.map((m) => m.hours),
    [8, 8, 1, 1, 1, 4, 8, 8, 8, 8],
  );
  assert.equal(markets[2].spot, 99);
  api.done();
});
