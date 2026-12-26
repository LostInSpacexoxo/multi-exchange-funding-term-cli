#!/usr/bin/env node
import { Command, Option } from "commander";
import {
  venues,
  type Venue,
  term,
  spreads,
  runCarry,
  cancelOwned,
  notice,
  fetchMarkets,
  csv,
} from "./index.js";
import { table } from "./output.js";

const program = new Command()
  .name("multi-exchange-funding-term-cli")
  .version("0.1.0")
  .description(
    "Compare perpetual funding and prepare capped carry limit orders. " +
      notice,
  );
const market = (command: string, description: string) =>
  program
    .command(command)
    .description(description)
    .requiredOption("--symbol <symbol>", "BASE/USDT")
    .option("--exchanges <venues>", "comma-separated: " + venues.join(","))
    .option("--fixture", "synthetic offline data");
const exchanges = (s?: string) =>
  s?.split(",").map((x) => x.trim().toLowerCase() as Venue);
type Query = {
  symbol: string;
  exchanges?: string;
  fixture?: boolean;
  json?: boolean;
  csv?: boolean;
};
for (const command of ["term", "spreads"]) {
  const cmd = market(
    command,
    command === "term"
      ? "Trailing APR, z-scores and history coverage"
      : "Rank gross funding spreads",
  );
  for (const mode of ["table", "json", "csv"])
    cmd.addOption(
      new Option("--" + mode).conflicts(
        ["table", "json", "csv"].filter((x) => x !== mode),
      ),
    );
  cmd.action(async (o: Query) => {
    const markets = await fetchMarkets(o.symbol, {
      exchanges: exchanges(o.exchanges),
      fixture: o.fixture,
    });
    const rows = markets.map(term);
    const pairs = spreads(markets);
    const isTerm = command === "term";
    if (o.json)
      console.log(
        JSON.stringify(isTerm ? rows : { venues: rows, pairs }, null, 2),
      );
    else {
      if (o.fixture) console.error("Fixture data");
      if (!isTerm)
        for (const r of rows)
          if (!r.funding) console.error(r.venue + " " + (r.error || r.note));
      if (o.csv) console.log(csv(isTerm ? rows : pairs));
      else
        console.log(
          table(
            isTerm
              ? rows.map((r) => ({
                  venue: r.venue,
                  now: r.currentApr,
                  "8h": r.apr8h,
                  "24h": r.apr24h,
                  "7d": r.apr7d,
                  "30d": r.apr30d,
                  z7d: r.z7d,
                  z30d: r.z30d,
                  slope: r.slope,
                  extreme: r.extreme,
                  history: r.coverage,
                  notes: r.error || r.note,
                }))
              : pairs,
          ),
        );
    }
    if (rows.every((r) => r.error) || (!isTerm && !pairs.length))
      process.exitCode = 1;
  });
}
const live = (cmd: Command) =>
  cmd.option("--live", "send signed requests with env credentials. " + notice);
live(market("plan-carry", "Preview matched carry orders (JSON)"))
  .requiredOption(
    "--notional-usd <amount>",
    "maximum per leg, up to 100",
    Number,
  )
  .addOption(new Option("--long-exchange <venue>").choices(venues))
  .addOption(new Option("--short-exchange <venue>").choices(venues))
  .action(
    async (
      o: Query & {
        live?: boolean;
        notionalUsd: number;
        longExchange?: Venue;
        shortExchange?: Venue;
      },
    ) => {
      if (o.live) console.error(notice);
      const plan = await runCarry(o.symbol, {
        ...o,
        exchanges: exchanges(o.exchanges),
      });
      console.log(JSON.stringify(plan, null, 2));
    },
  );
live(
  program
    .command("cancel-owned")
    .description("Preview cancellation of journaled orders (JSON)"),
)
  .addOption(new Option("--exchange <venue>").choices(venues))
  .action(async (o: { live?: boolean; exchange?: Venue }) => {
    if (o.live) console.error(notice);
    const result = await cancelOwned(o);
    console.log(JSON.stringify(result, null, 2));
    if (o.live && result.orders.some((r) => r.state !== "cancelled"))
      process.exitCode = 1;
  });
try {
  await program.parseAsync();
} catch (e) {
  console.error(e instanceof Error ? e.message : "Request failed");
  process.exitCode = 1;
}
