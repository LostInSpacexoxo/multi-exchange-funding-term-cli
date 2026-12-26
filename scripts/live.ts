import { fetchMarkets, term } from "../src/index.js";
if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Live public tests disabled. Set RUN_LIVE_TESTS=1 to opt in.");
  process.exitCode = 1;
} else {
  for (const m of await fetchMarkets("BTC/USDT")) {
    const row = term(m);
    const pass = !m.error && (row.funding || row.spotOnly);
    console.log(
      pass ? "PASS" : "FAIL",
      m.venue,
      m.instrument,
      "funding",
      m.rate,
      "history",
      row.coverage,
      "price",
      m.mark ?? m.spot,
      row.error || row.note,
    );
    if (!pass) process.exitCode = 1;
  }
}
