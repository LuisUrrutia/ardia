# Dashboard: ClickHouse queries and the admin MCP

## Reading telemetry fast and correctly

Dashboard sections read `telemetry.otel_logs` directly instead of the `telemetry.events` view. The view converts `Timestamp`, runs `FINAL` and casts the whole `LogAttributes` map, which defeats partition and primary-key pruning.

Rules for every query in `apps/dashboard/src/server/`:

- **Prune.** Bound every scan with `otelDateSpan(start)` or `otelRecentDays(n)` from `sql.ts`: `toDate(Timestamp)` bounds for the `(Event, toDate(Timestamp), Uuid)` key plus `Timestamp <= now() + INTERVAL 5 MINUTE` against clients with future clocks.
- **Keep PostHog history.** Sept 29-30 2026 lives only in `telemetry.posthog_events`. Use `FROM ${otelLogs(start)}`: it is the bare table from the Oct 1 cutover (`POSTHOG_CUTOFF_MS`) on and a union mapped to otel column names before it. `OTEL_SITE` and `OTEL_APP_SOURCE` accept `posthog-cloud` for those rows.
- **Filter self-tests.** Use `OTEL_VALID`, `OTEL_SITE`, `OTEL_APP_SOURCE` or `OTEL_DAILY`; each drops `ardia-selftest`, `netnyahoo-selftest` and `0.0.0-selftest`.
- **FINAL only where it is cheap and counts are headline numbers.** `otel_logs` is a `ReplacingMergeTree`, so retried inserts stay duplicated until a merge. Measured in December 2026 over 30 days: 129 of 388,876 `daily_active` rows, 37 of 86,572 `app_launched`, 1 of 27,730 `$exception`, none for `$pageview` and `app_freeze`. `dailyRows` reads `FINAL` (0.72 s vs 0.66 s on 90 days). Multi-event scans that read `LogAttributes` stay without it: with `FINAL` a 90-day scan exceeds the 500 MB per-query memory cap.
- **Protect the box.** ClickHouse is a 4 GB server that also ingests live telemetry. Dashboard queries go through `query()` (2 in flight, coalesced, cached); admin queries go through `queryWithMeta()` (its own lane: 1 in flight, 8 waiting, `readonly=2`, `limit`, row and time caps, and a 32 MB response cap enforced while streaming, because ClickHouse's `max_result_bytes` only stops at block boundaries), and the MCP analysis tools (`clickhouse_correlate`, `ardia_insights`) hold that lane while their dashboard queries run. MCP batches run one message at a time. Every session runs in UTC (`session_timezone`).

## Admin MCP server (`/mcp`)

A Streamable HTTP JSON-RPC endpoint for admins, mirrored by the SQL workbench at `/explorer`.

- **Auth.** A dashboard session cookie, or `Authorization: Bearer ardia_mcp_...` minted on `/explorer`. Tokens are HMAC-signed with `MCP_SIGNING_SECRET` (falls back to the Hexclave server key), carry the admin's user id, expire after at most 90 days and are rechecked against the admin flag every 60 s, so removing an admin revokes their tokens. Rotating `MCP_SIGNING_SECRET` revokes all of them.
- **Transport.** Browser requests from another origin are refused (MCP clients such as Claude Code send no Origin; the dashboard's own pages are same-origin), and no CORS headers are served; `GET` with `Accept: text/event-stream` answers 405 because the server never streams; notifications and client responses get 202; batches hold at most 16 messages.
- **SQL.** `mcp-sql.ts` accepts one `SELECT`/`WITH`/`SHOW`/`DESCRIBE`/`EXPLAIN`/`EXISTS` statement, rejects `SETTINGS`/`FORMAT`/`INTO OUTFILE` and every external table function family (`url`, `remote*`, `s3*`, `file`, `iceberg*`, `cluster*`, ...), including quoted names. It refuses `#` comments, `$$` heredocs and nested or unterminated comments and strings, which its lexer cannot see through, so an inline `SETTINGS` cannot hide behind them. The ClickHouse user is itself `readonly=2`, so the validator is a second line, not the only one.
