# Funding term CLI v0.1.0

## Goal

Provide a typed ESM library and CLI to compare perpetual funding, rank carry pairs and prepare bounded, owned limit orders through ten Siebly SDKs.

## Decisions

- Use SDK public methods for keyless market snapshots, preserve venue limitations and isolate failures. Use deterministic synthetic fixtures offline.
- Normalize interval rates to simple annual percent. Report trailing means, coverage, current z-scores, long minus short maturity slope and historical pair percentiles on aligned samples. Missing data stays missing.
- Support table, JSON and spreadsheet-safe CSV. Match base exposure using instrument increments. Require explicit live intent, credentials and validated market constraints. Keep SDK attribution defaults. Journal before submission, enforce cumulative caps and limit cancellation to recorded orders. Fixture execution stays offline.

## Acceptance criteria

All ten adapters expose capabilities and usable public observations or explicit errors. Dry runs require no credentials. Live actions fail closed on invalid inputs, caps or uncertain ownership. The package ships a working command, ESM exports, declarations, MIT license and usage including Hyperliquid fees.

## Test plan

Exercise analytics, fixtures, output escaping, adapter errors, risk and ownership offline. Inspect locally mocked signed SDK requests for attribution on every venue. Run typecheck, build, lint, offline tests, package installation checks and negative live gate. Leave live public tests opt-in and do not contact production during development.
