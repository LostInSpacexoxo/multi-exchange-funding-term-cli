# multi-exchange-funding-term-cli

```sh
npm install multi-exchange-funding-term-cli
npx multi-exchange-funding-term-cli term --symbol BTC/USDT --fixture
```

**Hyperliquid referral and 0.1% builder fee**
On the first trading action, including cancellation, the [Hyperliquid SDK](https://github.com/sieblyio/hyperliquid-api#readme) attempts to set the `SIEBLY` referral. It includes a 0.1% builder fee on orders when approval is confirmed. With a main-wallet key it may attempt approval in the background. An agent wallet cannot grant approval. A failed approval check can leave the order without the builder fee. Review [builder codes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes) before enabling live actions.

Install from GitHub with Node.js 22.12+ and npm. The Git install builds TypeScript during preparation.

```sh
npm install github:LostInSpacexoxo/multi-exchange-funding-term-cli
npx multi-exchange-funding-term-cli --help
```

Version 0.1.0 provides a CLI and typed ESM library for comparing perpetual funding. Public reads need no credentials. Use `--fixture` for fully offline synthetic data. Without that flag the commands fetch public markets. Orders and cancellations default to previews.

## Compare venues

```sh
npx multi-exchange-funding-term-cli term --symbol BTC/USDT --fixture --exchanges binance,bybit,coinbase,bitget
```

Fixture output, with funding in annual percent

```text
venue     now     8h     24h    7d     30d    z7d    z30d   slope          extreme  history  notes
binance   3.504   1.894  3.525  2.762  2.624  0.409  0.474  contango       false    full     —
bybit     4.380   5.231  5.694  3.821  3.507  0.296  0.470  backwardation  false    full     —
coinbase  —       —      —      —      —      —      —      —              false    none     Spot only
bitget    14.016  6.339  4.654  5.164  5.261  4.899  4.713  backwardation  true     full     —
```

```sh
npx multi-exchange-funding-term-cli spreads --symbol BTC/USDT --fixture --exchanges gateio,binance,bitget
```

Fixture output

```text
symbol    long     short    spread8hBps  carryApr  percentile  samples  extreme
BTC/USDT  gateio   bitget   1.440        15.768    100         90       true
BTC/USDT  binance  bitget   0.960        10.512    100         90       true
BTC/USDT  gateio   binance  0.480        5.256     55.556      90       false
```

For keyless public data, omit `--fixture`. Select one of `--table` (default), `--json` or `--csv`. The CSV writer escapes formula-like text and preserves signed numbers. Diagnostics go to stderr.

```sh
npx multi-exchange-funding-term-cli term --symbol ETH/USDT --json
npx multi-exchange-funding-term-cli spreads --symbol SOL/USDT --exchanges okx,bybit,binance --csv
```

- **Curve** uses settled observations in the trailing 8, 24, 168 and 720 hours through the snapshot time. Simple APR in percent is the fractional interval rate multiplied by 8760 × 100 and divided by interval hours. Each window averages available normalized observations. Historical intervals use settlement spacing when supported by the data, with the current interval as fallback. A changed schedule or missing settlement can affect estimates.
- **Current** uses each venue's reported rate, which may be indicative or last settled. The 7d and 30d z-scores divide its deviation from each window mean by population standard deviation. Fewer than two observations or zero variance gives null. An absolute score of at least two flags an extreme.
- **Slope** is 30d minus 8h APR in percentage points. Positive is labeled contango, negative backwardation. The curve summarizes past funding and makes no prediction of future payments.
- **Spreads** rank each pair once by short minus long current APR. The equivalent eight-hour spread is in basis points. The percentile counts historical spreads at or below today's spread in the same direction, using settlements matched to the nearest minute within 30 days. No matches gives null. A positive spread at or above the 95th percentile with 20 or more matches is extreme.
- **Coverage** is estimated from sampled hours. Short histories can contribute to multiple windows. Inspect JSON for sample counts in window order, interval, instrument, price, order eligibility and per-venue failures. Spread JSON includes both venues and pairs. Reads continue after individual errors and fail if every venue fails or a spread cannot be formed.

## Markets and SDKs

The Siebly SDKs are easy to use here because their typed clients expose exchange-specific requests, handle signing and apply broker identifiers. Their WebSocket clients also provide reconnect handling. This CLI takes REST snapshots. It leaves attribution fields and headers to each SDK.

Use `BASE/USDT`. BTC examples below show the actual instrument mapping. USD, USDC and USDT are treated at parity for comparison and sizing. Quotes can diverge. Product availability, regional access, history limits and contract sizes vary. A venue can supply funding without sufficient rules for planning.

| Exchange flag | BTC market and limitations | SDK |
| --- | --- | --- |
| gateio | BTC_USDT, USDT contract multiplier | [gateio-api on npm](https://www.npmjs.com/package/gateio-api) · [GitHub](https://github.com/sieblyio/gateio-api) |
| kucoin | XBTUSDTM, public history may be truncated | [kucoin-api on npm](https://www.npmjs.com/package/kucoin-api) · [GitHub](https://github.com/sieblyio/kucoin-api) |
| coinbase | BTC-PERP-INTX public product price and funding, International history when available. BTC-USD spot only if perpetual data is missing. Fixture uses spot only. | [coinbase-api on npm](https://www.npmjs.com/package/coinbase-api) · [GitHub](https://github.com/sieblyio/coinbase-api) |
| hyperliquid | BTC, hourly USDC perpetual | [@siebly/hyperliquid-api on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| kraken | PF_XBTUSD, relative hourly rate or absolute funding divided by index | [@siebly/kraken-api on npm](https://www.npmjs.com/package/@siebly/kraken-api) · [GitHub](https://github.com/sieblyio/kraken-api) |
| htx | BTC-USDT linear swap, paged history and latest one-minute mark close. Fixture has four days. | [@siebly/htx-api on npm](https://www.npmjs.com/package/@siebly/htx-api) · [GitHub](https://github.com/sieblyio/htx-api) |
| binance | BTCUSDT USD-M, latest funding and interval adjustments | [binance on npm](https://www.npmjs.com/package/binance) · [GitHub](https://github.com/sieblyio/binance) |
| bybit | BTCUSDT linear, paged history | [bybit-api on npm](https://www.npmjs.com/package/bybit-api) · [GitHub](https://github.com/sieblyio/bybit-api) |
| okx | BTC-USDT-SWAP, base-denominated contract value required for orders | [okx-api on npm](https://www.npmjs.com/package/okx-api) · [GitHub](https://github.com/sieblyio/okx-api) |
| bitget | BTCUSDT USDT-FUTURES, paged history | [bitget-api on npm](https://www.npmjs.com/package/bitget-api) · [GitHub](https://github.com/sieblyio/bitget-api) |

## Preview carry and cancellation

```sh
npx multi-exchange-funding-term-cli plan-carry --symbol BTC/USDT --notional-usd 100 --fixture
npx multi-exchange-funding-term-cli plan-carry --symbol ETH/USDT --notional-usd 100 --long-exchange binance --short-exchange bybit
npx multi-exchange-funding-term-cli cancel-owned
npx multi-exchange-funding-term-cli cancel-owned --exchange binance
```

Each plan shows SDK method names and input payloads before SDK signing and attribution. By default the highest positive, size-compatible gross spread wins. Pin either leg or both. Pinning both also allows a non-positive dry run. The USD budget is per leg. Buy prices round down and sells round up to the tick. Both legs round down to a common base quantity using lot sizes and multipliers. For example, the first fixture command sizes each leg to 0.001 BTC at 60,000, or $60.

**Live actions can leave unhedged positions.** Append `--live` only after reviewing both legs, account permissions, position modes, collateral and margin settings. The command fetches fresh quotes and can choose a different pair. Fixture execution is blocked. Live plans require positive gross carry, marks within 5% of each other and snapshots no older than 60 seconds. Orders are sequential limits. One leg can fill while the other fails. There is no automatic unwind. Fees, slippage, liquidation, basis and changing funding can outweigh the estimate.

Supply credentials through the process environment only. For each selected venue use the uppercase exchange flag followed by `_API_KEY` and `_API_SECRET`, for example `BINANCE_API_KEY` and `BINANCE_API_SECRET`. Coinbase uses its CDP key name and private key. KuCoin, OKX and Bitget also require `_API_PASSPHRASE` with the venue prefix. Hyperliquid uses only `HYPERLIQUID_PRIVATE_KEY`. Disable debug and SDK trace logging. The CLI has no telemetry.

Hard limits are **$100 per order, $200 per process, $500 per rolling 24 hours and four unresolved orders**. Totals include both legs and cancellation does not refund the budget. The local journal at `~/.multi-exchange-funding-term-cli/orders.json` covers this installation's orders under the same home directory. Other tools, hosts and accounts can have additional exposure.

Live operations lock the journal and reserve each leg before submission. Acknowledged IDs have a keyed ownership receipt. `cancel-owned --live` checks the same credentials and requests cancellation only for those recorded IDs. An acknowledgement may precede final settlement. Verify fills directly at each venue. Pending entries without a confirmed ID cannot be cancelled by this command. Failed cancellations and unknown orders retain capacity. The CLI does not poll fills. After a crash, fill or ambiguous response, reconcile IDs and positions at the venue before retrying or manually correcting journal states. Preserve timestamps and amounts for daily caps. Clear a stale lock directory only after confirming the writer has stopped.

## ESM library

```ts
import { fetchMarkets, term, spreads, planCarry } from "multi-exchange-funding-term-cli"

const markets = await fetchMarkets("BTC/USDT", { fixture: true })
console.table(markets.map(term))
console.table(spreads(markets))
console.log(planCarry(markets, { notionalUsd: 100 }))
```

`planCarry` only builds templates. `runCarry(symbol, options)` fetches its own markets and `cancelOwned(options)` reads the journal. Both require explicit `live: true` to send signed requests.

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests mock public data and signed requests across all ten SDKs with generated credentials. Package verification requires `tar` and installs the packed release in a temporary directory. The optional public check exits nonzero without opt-in. It sends keyless market requests only and reports each venue.

```sh
RUN_LIVE_TESTS=1 npm run test:live
```

[MIT license](LICENSE)
