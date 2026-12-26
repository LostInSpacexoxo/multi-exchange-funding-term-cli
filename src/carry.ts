import { Decimal } from "decimal.js";
import {
  HOUR,
  annualize,
  type Market,
  type Venue,
  venues,
} from "./analytics.js";
import { fetchMarkets } from "./markets.js";
import {
  template,
  credentials,
  submit,
  cancel,
  receipt,
  notice,
  type Order,
} from "./orders.js";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const caps = Object.freeze({
  orderUsd: 100,
  sessionUsd: 200,
  dayUsd: 500,
  openOrders: 4,
});
export type CarryOptions = {
  notionalUsd: number;
  longExchange?: Venue;
  shortExchange?: Venue;
};
function validate(o: CarryOptions) {
  if (
    !Number.isFinite(o.notionalUsd) ||
    o.notionalUsd <= 0 ||
    o.notionalUsd > caps.orderUsd
  )
    throw Error("Notional must be positive and at most $100 per leg");
  if (o.longExchange && o.longExchange === o.shortExchange)
    throw Error("Choose different venues");
}
// Least common base increment, including contract multipliers.
function commonStep(a: Decimal, b: Decimal) {
  let x = a,
    y = b;
  while (!y.isZero()) {
    const r = x.mod(y);
    x = y;
    y = r;
  }
  return a.mul(b).div(x);
}
function quote(m: Market, buy: boolean) {
  const rules = m.rules!;
  const tick = new Decimal(rules.tick);
  const price = new Decimal(m.mark!)
    .div(tick)
    .toDecimalPlaces(0, buy ? Decimal.ROUND_DOWN : Decimal.ROUND_UP)
    .mul(tick);
  const step = new Decimal(rules.step).mul(rules.multiplier);
  if (
    !step.isPositive() ||
    step.isZero() ||
    !price.gt(0) ||
    !price.isFinite() ||
    !step.isFinite()
  )
    throw Error("Invalid instrument constraints");
  return { m, rules, buy, price, step };
}
export interface CarryLeg {
  instrument: string;
  side: "long" | "short";
  limit: string;
  baseQty: string;
  notionalUsd: number;
  order: Order;
}
export interface CarryPlan {
  symbol: string;
  fixture: boolean;
  carryApr: number;
  legs: [CarryLeg, CarryLeg];
}
function sizePair(
  a: Market,
  b: Market,
  usd: number,
): CarryPlan["legs"] | undefined {
  const long = quote(a, true),
    short = quote(b, false);
  const step = commonStep(long.step, short.step);
  const baseQty = new Decimal(usd)
    .div(Decimal.max(long.price, short.price))
    .div(step)
    .floor()
    .mul(step);
  if (!baseQty.gt(0)) return;
  const legs = [long, short].map<CarryLeg | undefined>(
    ({ m, rules, buy, price }) => {
      const size = baseQty.div(rules.multiplier);
      const value = price.mul(baseQty);
      if (
        !size.mod(rules.step).isZero() ||
        size.lt(rules.minSize) ||
        value.lt(rules.minUsd) ||
        value.gt(usd) ||
        !size.eq(size.toNumber()) ||
        !price.eq(price.toNumber())
      )
        return;
      return {
        instrument: m.instrument,
        side: buy ? "long" : "short",
        limit: price.toFixed(),
        baseQty: baseQty.toFixed(),
        notionalUsd: value.toNumber(),
        order: template(
          m.venue,
          m.instrument,
          buy,
          size.toFixed(),
          price.toFixed(),
        ),
      };
    },
  );
  if (legs[0] && legs[1]) return [legs[0], legs[1]];
}

export function planCarry(markets: Market[], options: CarryOptions): CarryPlan {
  validate(options);
  if (markets.some((m) => m.symbol !== markets[0].symbol))
    throw Error("Mixed symbols");
  const available = markets.filter(
    (m) => m.rules && m.mark && m.mark > 0 && m.rate !== null && !m.error,
  );
  const pairs = available.flatMap((a) =>
    available
      .filter(
        (b) =>
          a.venue !== b.venue &&
          (!options.longExchange || options.longExchange === a.venue) &&
          (!options.shortExchange || options.shortExchange === b.venue),
      )
      .map((b) => ({
        a,
        b,
        carryApr: annualize(b.rate!, b.hours) - annualize(a.rate!, a.hours),
      })),
  );
  for (const { a, b, carryApr } of pairs.sort(
    (a, b) => b.carryApr - a.carryApr,
  )) {
    if (carryApr <= 0 && !(options.longExchange && options.shortExchange))
      continue;
    if (Math.abs(a.mark! / b.mark! - 1) > 0.05) continue;
    const legs = sizePair(a, b, options.notionalUsd);
    if (legs)
      return {
        symbol: a.symbol,
        fixture: !!a.fixture || !!b.fixture,
        carryApr,
        legs,
      };
  }
  throw Error(
    "No eligible pair at this size. Check funding, market rules and minimum order sizes.",
  );
}

type Entry = {
  venue: Venue;
  instrument: string;
  at: number;
  usd: number;
  state: "pending" | "open" | "cancelled";
  id?: string;
  proof?: string;
};
let sessionUsd = new Decimal(0);
function readJournal(path: string): Entry[] {
  let data: Entry[];
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw Error("Cannot read owned-order journal");
  }
  if (
    !Array.isArray(data) ||
    data.some(
      (r) =>
        !r ||
        !venues.includes(r.venue) ||
        typeof r.instrument !== "string" ||
        !Number.isSafeInteger(r.at) ||
        r.at <= 0 ||
        !Number.isFinite(r.usd) ||
        r.usd <= 0 ||
        !["pending", "open", "cancelled"].includes(r.state) ||
        (r.state !== "pending" && (!r.id || !r.proof)),
    )
  )
    throw Error("Invalid journal");
  return data;
}
async function locked<T>(
  live: boolean,
  fn: (rows: Entry[], save: () => void) => Promise<T>,
) {
  const dir = join(homedir(), ".multi-exchange-funding-term-cli");
  const path = join(dir, "orders.json"),
    lock = path + ".lock";
  if (!live)
    return fn(readJournal(path), () => {
      throw Error("Dry run");
    });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw Error("Journal locked or unavailable");
  }
  try {
    const rows = readJournal(path);
    return await fn(rows, () => {
      const tmp = join(lock, "new");
      writeFileSync(tmp, JSON.stringify(rows), {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
      renameSync(tmp, path);
    });
  } finally {
    rmdirSync(lock);
  }
}

export async function runCarry(
  symbol: string,
  options: CarryOptions & {
    fixture?: boolean;
    live?: boolean;
    exchanges?: readonly Venue[];
  },
) {
  const o = { ...options };
  validate(o);
  const live = o.live === true;
  if (live && o.fixture) throw Error("Fixture orders cannot go live");
  if (live) {
    if (o.longExchange) credentials(o.longExchange);
    if (o.shortExchange) credentials(o.shortExchange);
    const candidates = o.exchanges ?? venues;
    if (candidates.length === 2) {
      for (const venue of candidates) credentials(venue);
    } else {
      const configured = candidates.filter((venue) => {
        try {
          credentials(venue);
          return true;
        } catch {
          return false;
        }
      });
      if (configured.length < 2)
        throw Error(
          "Live trading requires two configured venue credentials and debug tracing disabled",
        );
    }
  }
  const markets = await fetchMarkets(symbol, o);
  const plan = planCarry(markets, o);
  if (!live) return { ...plan, mode: "dry-run" as const, caps };
  if (plan.fixture || plan.carryApr <= 0)
    throw Error("Live orders require positive gross carry and live data");
  const keys = plan.legs.map((l) => credentials(l.order.venue));
  return locked(true, async (rows, save) => {
    const now = Date.now();
    const total = plan.legs.reduce(
      (n, l) => n.plus(l.notionalUsd),
      new Decimal(0),
    );
    const recent = rows
      .filter((r) => r.at >= now - 24 * HOUR)
      .reduce((n, r) => n.plus(r.usd), total);
    if (
      sessionUsd.plus(total).gt(caps.sessionUsd) ||
      recent.gt(caps.dayUsd) ||
      rows.filter((r) => r.state !== "cancelled").length + 2 > caps.openOrders
    )
      throw Error("Session, daily or open-order cap exceeded");
    sessionUsd = sessionUsd.plus(total);
    const ids: string[] = [];
    for (const [i, leg] of plan.legs.entries()) {
      const { order, instrument } = leg;
      if (Date.now() - markets[0].asOf > 60000)
        throw Error("Stale quotes. Reconcile any earlier leg before retrying.");
      const row: Entry = {
        venue: order.venue,
        instrument,
        usd: leg.notionalUsd,
        state: "pending",
        at: Date.now(),
      };
      rows.push(row);
      save();
      try {
        const id = await submit(order, keys[i]);
        row.id = id;
        row.proof = receipt(keys[i], row.venue, instrument, id);
        row.state = "open";
        save();
        ids.push(id);
      } catch {
        throw Error(
          "Live order uncertain on " +
            row.venue +
            ". Check fills and journal immediately. Earlier legs may be open.",
        );
      }
    }
    return { ...plan, mode: "live" as const, ids, notice, caps };
  });
}

export async function cancelOwned(
  options: { live?: boolean; exchange?: Venue } = {},
) {
  const live = options.live === true,
    venue = options.exchange;
  return locked(live, async (rows, save) => {
    const selected = rows.filter(
      (r) => r.state !== "cancelled" && (!venue || venue === r.venue),
    );
    const targets = selected.map((r) => {
      if (!live || r.state === "pending") return;
      const keys = credentials(r.venue);
      if (receipt(keys, r.venue, r.instrument, r.id!) !== r.proof)
        throw Error("Ownership check failed");
      return keys;
    });
    const orders = [];
    for (const [i, r] of selected.entries()) {
      const keys = targets[i];
      if (keys) {
        const success = await cancel(r.venue, r.instrument, r.id!, keys).catch(
          () => false,
        );
        if (success) {
          r.state = "cancelled";
          save();
        }
      }
      orders.push({
        venue: r.venue,
        instrument: r.instrument,
        id: r.id,
        state: r.state,
      });
    }
    return {
      mode: live ? "live" : "dry-run",
      orders,
      notice: live ? notice : undefined,
    };
  });
}
