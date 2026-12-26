import { RestClient as Gate } from "gateio-api";
import { FuturesClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient, CBInternationalClient } from "coinbase-api";
import { RestClient as Hyper } from "@siebly/hyperliquid-api";
import { DerivativesClient } from "@siebly/kraken-api";
import { FuturesClient as Htx } from "@siebly/htx-api";
import { USDMClient } from "binance";
import { RestClientV5 } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 } from "bitget-api";
import {
  venues,
  HOUR,
  type Venue,
  type Sample,
  type Market,
  type Rules,
} from "./analytics.js";

const network = { timeout: 10000, maxRedirects: 0 };
export function normalizeSymbol(symbol: string) {
  const s = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,15}\/USDT$/.test(s)) throw Error("Expected BASE/USDT");
  return s;
}
const xbt = (base: string) => (base === "BTC" ? "XBT" : base);
function instrument(venue: Venue, base: string) {
  switch (venue) {
    case "kucoin":
      return xbt(base) + "USDTM";
    case "kraken":
      return "PF_" + xbt(base) + "USD";
    case "coinbase":
      return base + "-PERP-INTX";
    case "htx":
      return base + "-USDT";
    case "gateio":
      return base + "_USDT";
    case "okx":
      return base + "-USDT-SWAP";
    case "hyperliquid":
      return base;
    default:
      return base + "USDT";
  }
}
function number(v: unknown) {
  if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return NaN;
  return Number(v);
}
function rules(
  tick: unknown,
  step: unknown,
  multiplier: unknown = 1,
  minSize: unknown = step,
  minUsd: unknown = 0,
): Rules | undefined {
  const values = [tick, step, multiplier, minSize, minUsd].map(number);
  if (!values.every((v, i) => Number.isFinite(v) && (i === 4 ? v >= 0 : v > 0)))
    return;
  return {
    tick: values[0],
    step: values[1],
    multiplier: values[2],
    minSize: values[3],
    minUsd: values[4],
  };
}
function sample(time: unknown, rate: unknown): Sample {
  return { time: number(time), rate: number(rate) };
}
async function pages(
  load: (page: number, end: number) => Promise<Sample[]>,
  size: number,
  now: number,
) {
  const rows: Sample[] = [];
  let end = now;
  for (let i = 1; i <= Math.ceil(720 / size); i++) {
    const next = await load(i, end).catch(() => []);
    rows.push(...next);
    const oldest = Math.min(...next.map((s) => s.time));
    if (next.length < size || oldest <= now - 720 * HOUR || !(oldest < end))
      break;
    end = oldest - 1;
  }
  return rows;
}

async function read(
  venue: Venue,
  symbol: string,
  asOf: number,
): Promise<Market> {
  const base = symbol.split("/")[0],
    id = instrument(venue, base);
  const market: Market = {
    venue,
    symbol,
    instrument: id,
    asOf,
    hours: 8,
    rate: null,
    history: [],
    mark: null,
    spot: null,
  };
  const finish = (
    rate: unknown,
    mark: unknown,
    hours: unknown,
    history: Sample[],
    limits?: Rules,
  ): Market => {
    const valid = history
      .filter(
        (s) =>
          s.time <= asOf && Number.isFinite(s.time) && Number.isFinite(s.rate),
      )
      .sort((a, b) => b.time - a.time);
    const interval =
      number(hours) || Math.round((valid[0]?.time - valid[1]?.time) / HOUR);
    if (!Number.isFinite(number(rate)) || !(interval > 0 && interval <= 24))
      throw Error("Missing funding");
    // A settlement covers the period since the previous settlement.
    const samples = valid.map((s, i) => {
      const elapsed = (s.time - valid[i + 1]?.time) / HOUR;
      const gap = Math.round(elapsed);
      // A single longer gap can also mean a missing observation.
      const adjacent = [
        valid[i - 1]?.time - s.time,
        valid[i + 1]?.time - valid[i + 2]?.time,
      ];
      const supported =
        gap <= interval || adjacent.some((ms) => Math.round(ms / HOUR) === gap);
      return {
        ...s,
        hours:
          supported &&
          Math.abs(elapsed - gap) < 1 / 60 &&
          [1, 2, 4, 8].includes(gap)
            ? gap
            : interval,
      };
    });
    const price = number(mark);
    return {
      ...market,
      rate: number(rate),
      hours: interval,
      mark: Number.isFinite(price) && price > 0 ? price : null,
      history: samples,
      rules: limits,
      note: [
        !valid.length && "History unavailable",
        !(price > 0) && "No price",
        !limits && "No trading rules",
      ]
        .filter(Boolean)
        .join(", "),
    };
  };
  switch (venue) {
    case "gateio": {
      const c = new Gate({}, network),
        p = { settle: "usdt", contract: id } as const;
      const [m, h] = await Promise.all([
        c.getFuturesContract(p),
        c.getFundingRates({ ...p, limit: 1000 }).catch(() => []),
      ]);
      return finish(
        m.funding_rate,
        m.mark_price,
        number(m.funding_interval) / 3600,
        h.map((x) => sample(x.t * 1000, x.r)),
        m.in_delisting
          ? undefined
          : rules(
              m.order_price_round,
              1,
              m.quanto_multiplier,
              m.order_size_min,
            ),
      );
    }
    case "kucoin": {
      const c = new Kucoin({}, network),
        p = { symbol: id };
      const [{ data: m }, h] = await Promise.all([
        c.getSymbol(p),
        c
          .getFundingRates({ ...p, from: asOf - 720 * HOUR, to: asOf })
          .then((x) => x.data)
          .catch(() => []),
      ]);
      return finish(
        m.fundingFeeRate,
        m.markPrice,
        (m.currentFundingRateGranularity || m.fundingRateGranularity) / HOUR,
        h.map((x) => sample(x.timepoint, x.fundingRate)),
        m.status === "Open"
          ? rules(m.tickSize, m.lotSize, m.multiplier)
          : undefined,
      );
    }
    case "coinbase": {
      const c = new CBAdvancedTradeClient({}, network);
      const [m, spot] = await Promise.all(
        [id, base + "-USD"].map((product_id) =>
          c.getPublicProduct({ product_id }).catch(() => undefined),
        ),
      );
      const ref = number(spot?.price);
      market.spot = Number.isFinite(ref) && ref > 0 ? ref : null;
      const rate = m?.future_product_details?.perpetual_details?.funding_rate;
      if (m && Number.isFinite(number(rate))) {
        const international = new CBInternationalClient({}, network);
        const history = await pages(
          async (page) => {
            const response = await international.getHistoricalFundingRates({
              instrument: base + "-PERP",
              result_limit: 100,
              result_offset: (page - 1) * 100,
            });
            const records: { event_time: string; funding_rate: string }[] =
              Array.isArray(response) ? response : response.results;
            return records.map((r) =>
              sample(Date.parse(r.event_time), r.funding_rate),
            );
          },
          100,
          asOf,
        );
        return finish(
          rate,
          m.price,
          1,
          history,
          m.trading_disabled || m.cancel_only
            ? undefined
            : rules(
                m.price_increment,
                m.base_increment,
                1,
                m.base_min_size,
                m.quote_min_size,
              ),
        );
      }
      if (!market.spot) throw Error("Unavailable");
      return {
        ...market,
        instrument: base + "-USD",
        note: "Spot only, public perpetual unavailable",
      };
    }
    case "hyperliquid": {
      const c = new Hyper({}, network);
      const [[meta, ctx], h] = await Promise.all([
        c.getPerpAssetContexts(),
        c
          .getFundingHistory({
            coin: base,
            startTime: asOf - 720 * HOUR,
            endTime: asOf,
          })
          .catch(() => []),
      ]);
      const i = meta.universe.findIndex(
          (u) => u.name === base && !u.isDelisted,
        ),
        u = meta.universe[i],
        m = ctx[i];
      const decimals = Math.max(
        0,
        Math.min(6 - u.szDecimals, 4 - Math.floor(Math.log10(+m.markPx))),
      );
      return finish(
        m.funding,
        m.markPx,
        1,
        h.map((x) => sample(x.time, x.fundingRate)),
        rules(10 ** -decimals, 10 ** -u.szDecimals, 1, 10 ** -u.szDecimals, 10),
      );
    }
    case "kraken": {
      const c = new DerivativesClient({}, network),
        p = { symbol: id };
      const [{ ticker: m }, h, info] = await Promise.all([
        c.getTicker(p),
        c
          .getHistoricalFundingRates(p)
          .then((x) => x.rates)
          .catch(() => []),
        c.getInstruments().catch(() => undefined),
      ]);
      const spec = info?.instruments.find(
        (x) => x.symbol.toUpperCase() === id && x.tradeable,
      );
      return finish(
        m.relativeFundingRate ?? number(m.fundingRate) / m.indexPrice,
        m.markPrice,
        1,
        h.map((x) => sample(Date.parse(x.timestamp), x.relativeFundingRate)),
        spec
          ? rules(
              spec.tickSize,
              10 ** -number(spec.contractValueTradePrecision),
            )
          : undefined,
      );
    }
    case "htx": {
      const c = new Htx({}, network),
        p = { contract_code: id };
      const [{ data: m }, h, mark, info] = await Promise.all([
        c.getLinearSwapFundingRate(p),
        pages(
          async (page) =>
            (
              await c.getLinearSwapHistoricalFundingRate({
                ...p,
                page_size: 50,
                page_index: page,
              })
            ).data.data.map((x) =>
              sample(x.funding_time, x.realized_rate || x.funding_rate),
            ),
          50,
          asOf,
        ),
        c
          .getLinearSwapMarkKlines({ ...p, period: "1min", size: 1 })
          .catch(() => undefined),
        c.getLinearSwapContractInfo(p).catch(() => undefined),
      ]);
      const spec = info?.data.find(
        (x) => x.contract_code === id && x.contract_status === 1,
      );
      return finish(
        m.funding_rate,
        mark?.data[0]?.close,
        m.next_funding_time
          ? (+m.next_funding_time - +m.funding_time) / HOUR
          : undefined,
        h,
        spec ? rules(spec.price_tick, 1, spec.contract_size) : undefined,
      );
    }
    case "binance": {
      const c = new USDMClient({}, network),
        p = { symbol: id };
      const [m, h, intervals, info] = await Promise.all([
        c.getMarkPrice(p),
        c.getFundingRateHistory({ ...p, limit: 1000 }).catch(() => []),
        c.getFundingRates().catch(() => undefined),
        c.getExchangeInfo().catch(() => undefined),
      ]);
      const filters = info?.symbols.find(
        (x) =>
          x.symbol === id &&
          x.status === "TRADING" &&
          x.contractType === "PERPETUAL",
      )?.filters;
      const price = filters?.find((x) => x.filterType === "PRICE_FILTER"),
        lot = filters?.find((x) => x.filterType === "LOT_SIZE"),
        min = filters?.find((x) => x.filterType === "MIN_NOTIONAL");
      return finish(
        m.lastFundingRate,
        m.markPrice,
        intervals?.find((x) => x.symbol === id)?.fundingIntervalHours ??
          (intervals ? 8 : undefined),
        h.map((x) => sample(x.fundingTime, x.fundingRate)),
        rules(price?.tickSize, lot?.stepSize, 1, lot?.minQty, min?.notional),
      );
    }
    case "bybit": {
      const c = new RestClientV5({}, network),
        p = { category: "linear", symbol: id } as const;
      const [ticker, h, info] = await Promise.all([
        c.getTickers(p),
        pages(
          async (_, endTime) =>
            (
              await c.getFundingRateHistory({ ...p, endTime, limit: 200 })
            ).result.list.map((x) =>
              sample(x.fundingRateTimestamp, x.fundingRate),
            ),
          200,
          asOf,
        ),
        c.getInstrumentsInfo(p).catch(() => undefined),
      ]);
      const m = ticker.result.list[0],
        spec = info?.result.list[0],
        lot = spec?.lotSizeFilter;
      return finish(
        m.fundingRate,
        m.markPrice,
        m.fundingIntervalHour || number(spec?.fundingInterval) / 60,
        h,
        spec?.status === "Trading"
          ? rules(
              spec.priceFilter.tickSize,
              lot?.qtyStep,
              1,
              lot?.minOrderQty,
              lot?.minNotionalValue,
            )
          : undefined,
      );
    }
    case "okx": {
      const c = new Okx({}, network),
        p = { instId: id },
        q = { ...p, instType: "SWAP" } as const;
      const [[m], h, mark, info] = await Promise.all([
        c.getFundingRate(p),
        pages(
          async (_, end) =>
            (
              await c.getFundingRateHistory({
                ...p,
                after: String(end + 1),
                limit: "100",
              })
            ).map((x) =>
              sample(x.fundingTime, x.realizedRate || x.fundingRate),
            ),
          100,
          asOf,
        ),
        c.getMarkPrice(q).catch(() => []),
        c.getInstruments(q).catch(() => []),
      ]);
      const spec = info[0];
      return finish(
        m.fundingRate,
        mark[0]?.markPx,
        (+m.nextFundingTime - +m.fundingTime) / HOUR,
        h,
        spec?.state === "live" && spec.ctValCcy === base
          ? rules(spec.tickSz, spec.lotSz, spec.ctVal, spec.minSz)
          : undefined,
      );
    }
    case "bitget": {
      const c = new RestClientV2({}, network),
        p = { symbol: id, productType: "USDT-FUTURES" } as const;
      const [current, h, ticker, info] = await Promise.all([
        c.getFuturesCurrentFundingRate(p),
        pages(
          async (page) =>
            (
              await c.getFuturesHistoricFundingRates({
                ...p,
                pageSize: "100",
                pageNo: String(page),
              })
            ).data.map((x) => sample(x.fundingTime, x.fundingRate)),
          100,
          asOf,
        ),
        c.getFuturesTicker(p).catch(() => undefined),
        c.getFuturesContractConfig(p).catch(() => undefined),
      ]);
      const m = current.data[0],
        spec = info?.data[0];
      return finish(
        m.fundingRate,
        ticker?.data[0]?.markPrice,
        m.fundingRateInterval,
        h,
        spec?.symbolStatus === "normal"
          ? rules(
              +spec.priceEndStep / 10 ** +spec.pricePlace,
              spec.sizeMultiplier,
              1,
              spec.minTradeNum,
              spec.minTradeUSDT,
            )
          : undefined,
      );
    }
  }
}

export function fixture(venue: Venue, symbol: string): Market {
  symbol = normalizeSymbol(symbol);
  const base = symbol.split("/")[0];
  const asOf = Date.UTC(2026, 0, 31),
    i = venues.indexOf(venue);
  const mark =
    ({ BTC: 60000, ETH: 3000, SOL: 150 } as Record<string, number>)[base] ??
    100;
  const hours = ["hyperliquid", "kraken"].includes(venue)
    ? 1
    : venue === "htx"
      ? 4
      : 8;
  const history = Array.from(
    { length: (venue === "htx" ? 96 : 720) / hours },
    (_, j) => ({
      time: asOf - j * hours * HOUR,
      rate: (hours * (i - 3 + Math.sin(j * 0.7 + i) * 3)) / 1000000,
    }),
  );
  const m: Market = {
    venue,
    symbol,
    instrument: instrument(venue, base),
    asOf,
    mark,
    spot: null,
    hours,
    history,
    rate: (hours * (i - 3 + (i === 9 ? 10 : 1))) / 1000000,
    fixture: true,
    rules: ["gateio", "kucoin", "htx", "okx"].includes(venue)
      ? rules(0.01, 1, 0.001)
      : rules(0.01, 0.0001),
  };
  return venue === "coinbase"
    ? {
        ...m,
        instrument: base + "-USD",
        note: "Spot only",
        rate: null,
        spot: mark,
        mark: null,
        rules: undefined,
        history: [],
      }
    : m;
}
export async function fetchMarkets(
  symbol: string,
  options: { exchanges?: readonly Venue[]; fixture?: boolean } = {},
): Promise<Market[]> {
  symbol = normalizeSymbol(symbol);
  const selected = [...(options.exchanges ?? venues)];
  if (
    !selected.length ||
    selected.some((v) => !venues.includes(v)) ||
    new Set(selected).size !== selected.length
  )
    throw Error("Invalid or duplicate exchange");
  const asOf = Date.now();
  return Promise.all(
    selected.map(async (venue) => {
      if (options.fixture) return fixture(venue, symbol);
      try {
        return await read(venue, symbol, asOf);
      } catch {
        return {
          venue,
          symbol,
          instrument: instrument(venue, symbol.split("/")[0]),
          asOf,
          mark: null,
          spot: null,
          hours: 0,
          rate: null,
          history: [],
          error: "Public data unavailable or invalid",
        };
      }
    }),
  );
}
