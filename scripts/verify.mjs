import console from "node:console";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const cwd = mkdtempSync(join(tmpdir(), "funding-pack-"));
const name = "multi-exchange-funding-term-cli";
const run = (bin, ...args) =>
  execFileSync(bin, args, { cwd, encoding: "utf8" });
try {
  const [{ filename }] = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", cwd],
      { encoding: "utf8" },
    ),
  );
  const files = run("tar", "-tzf", filename).trim().split("\n");
  for (const file of files) {
    assert.match(
      file,
      /^package\/(?:README\.md|LICENSE|package\.json|dist\/(?:analytics|markets|orders|carry|index|cli|output)\.(?:js|d\.ts))$/,
    );
    const content = run("tar", "-xOzf", filename, file);
    const forbidden =
      /\/workspace|\/home\/box|-----BEGIN [\w ]*PRIVATE KEY|(?:gh[pousr]_|github_pat_|npm_|sk-)[\w-]{20,}|AKIA[A-Z\d]{16}|(?:api[_-]?(?:key|secret|passphrase)|private[_-]?key|password|token)["']?\s*[:=]\s*["'][^"'\n]{6,}["']|node:test/i;
    assert.ok(!forbidden.test(content), "Review unexpected content in " + file);
  }
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
  run(
    "npm",
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "./" + filename,
  );
  const bin = join(cwd, "node_modules", ".bin", name);
  assert.match(run(bin, "--help"), /plan-carry/);
  assert.equal(
    JSON.parse(run(bin, "term", "--symbol", "BTC/USDT", "--fixture", "--json"))
      .length,
    10,
  );
  run(
    "node",
    "--input-type=module",
    "-e",
    `import {venues,fetchMarkets} from '${name}'; if(venues.length!==10||typeof fetchMarkets!=='function') throw Error('ESM exports')`,
  );
  writeFileSync(
    join(cwd, "check.mts"),
    `import {fetchMarkets,term,planCarry,type Market,type Venue} from '${name}'
 const markets:Market[]=await fetchMarkets("BTC/USDT",{fixture:true})
 const apr:number|null=term(markets[0]).apr8h
 const venue:Venue=planCarry(markets,{notionalUsd:100}).legs[0].order.venue`,
  );
  run(
    resolve("node_modules/.bin/tsc"),
    "--strict",
    "--target",
    "ES2023",
    "--module",
    "NodeNext",
    "--noEmit",
    "check.mts",
  );
  console.log(
    filename,
    files.length,
    "files checked. Clean install, help, fixture, ESM and declarations passed.",
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
