export const venues = Object.freeze([
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const);
export type Venue = (typeof venues)[number];
export const HOUR = 3600000;
export interface Sample {
  time: number;
  rate: number;
  hours?: number;
}
export interface Rules {
  tick: number;
  step: number;
  multiplier: number;
  minSize: number;
  minUsd: number;
}
export interface Market {
  venue: Venue;
  symbol: string;
  instrument: string;
  asOf: number;
  hours: number;
  rate: number | null;
  history: Sample[];
  mark: number | null;
  spot: number | null;
  rules?: Rules;
  note?: string;
  error?: string;
  fixture?: boolean;
}
export function annualize(rate: number, hours: number) {
  if (!Number.isFinite(rate) || !(hours > 0 && hours <= 24))
    throw Error("Invalid funding observation");
  return (rate * 365 * 24 * 100) / hours;
}
function observations(m: Market) {
  const samples = new Map<number, number>();
  for (const s of m.history) {
    if (
      s.time <= m.asOf &&
      s.time > m.asOf - 720 * HOUR &&
      Number.isFinite(s.rate)
    ) {
      samples.set(s.time, annualize(s.rate, s.hours ?? m.hours));
    }
  }
  return [...samples].sort(([a], [b]) => b - a);
}
function mean(values: number[]) {
  return values.length
    ? values.reduce((sum, n) => sum + n, 0) / values.length
    : null;
}
function z(current: number | null, values: number[]) {
  const avg = mean(values);
  if (
    avg === null ||
    current === null ||
    values.length < 2 ||
    values.every((n) => n === values[0])
  )
    return null;
  const sd = Math.sqrt(mean(values.map((n) => (n - avg) ** 2))!);
  return sd ? (current - avg) / sd : null;
}
export function term(m: Market) {
  const history = observations(m);
  const windows = [8, 24, 168, 720].map((h) =>
    history
      .filter(([time]) => time > m.asOf - h * HOUR)
      .map(([, rate]) => rate),
  );
  const samples = windows.map((w) => w.length);
  const [apr8h, apr24h, apr7d, apr30d] = windows.map(mean);
  const currentApr = m.rate === null ? null : annualize(m.rate, m.hours);
  const z7d = z(currentApr, windows[2]),
    z30d = z(currentApr, windows[3]);
  const slopePp = apr8h === null || apr30d === null ? null : apr30d - apr8h;
  const slope =
    slopePp === null
      ? null
      : Math.abs(slopePp) < 1e-10
        ? "flat"
        : slopePp > 0
          ? "contango"
          : "backwardation";
  const durations = new Map(m.history.map((s) => [s.time, s.hours ?? m.hours]));
  const coveredHours = history.reduce(
    (sum, [time]) => sum + durations.get(time)!,
    0,
  );
  const coverage = !samples[3]
    ? "none"
    : coveredHours < 720
      ? "partial"
      : "full";
  return {
    venue: m.venue,
    symbol: m.symbol,
    instrument: m.instrument,
    asOf: m.asOf,
    fixture: !!m.fixture,
    currentApr,
    apr8h,
    apr24h,
    apr7d,
    apr30d,
    z7d,
    z30d,
    slope,
    slopePp,
    extreme: [z7d, z30d].some((n) => Math.abs(n ?? 0) >= 2),
    intervalHours: m.rate === null ? null : m.hours,
    mark: m.mark,
    spot: m.spot,
    samples,
    coverage,
    funding: m.rate !== null,
    spotOnly: m.rate === null && m.spot !== null,
    orderable: !!m.rules && m.mark !== null && m.rate !== null,
    note: m.note ?? "",
    error: m.error ?? "",
  };
}
function aligned(m: Market) {
  return new Map(
    observations(m).map(([time, apr]) => [Math.round(time / 60000), apr]),
  );
}
export function spreads(markets: Market[]) {
  if (
    markets.some((m) => m.symbol !== markets[0].symbol) ||
    new Set(markets.map((m) => m.venue)).size !== markets.length
  )
    throw Error("Use one symbol and unique venues");
  const ranked = markets
    .filter((m) => m.rate !== null && !m.error)
    .map((m) => ({ m, apr: annualize(m.rate!, m.hours), history: aligned(m) }))
    .sort((a, b) => a.apr - b.apr);
  return ranked
    .flatMap((a, i) =>
      ranked.slice(i + 1).map((b) => {
        const carryApr = b.apr - a.apr;
        const past: number[] = [];
        for (const [t, n] of a.history) {
          const other = b.history.get(t);
          if (other !== undefined) past.push(other - n);
        }
        const percentile = past.length
          ? (100 * past.filter((n) => n <= carryApr).length) / past.length
          : null;
        return {
          symbol: a.m.symbol,
          long: a.m.venue,
          short: b.m.venue,
          spread8hBps: (carryApr * 100) / (365 * 3),
          carryApr,
          percentile,
          samples: past.length,
          extreme:
            past.length >= 20 &&
            percentile !== null &&
            percentile >= 95 &&
            carryApr > 0,
        };
      }),
    )
    .sort((a, b) => b.carryApr - a.carryApr);
}
