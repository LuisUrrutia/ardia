import assert from "node:assert/strict";
import { test } from "node:test";
import { validateReadOnlySql } from "./mcp-sql.ts";

test("allows clean read-only ClickHouse queries and trims trailing semicolons", () => {
  const res = validateReadOnlySql("SELECT count() FROM telemetry.otel_logs WHERE Event = 'daily_active' AND toDate(Timestamp) >= today() - 7;");
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.leadingKeyword, "SELECT");
    assert.ok(!res.sql.endsWith(";"));
    assert.equal(res.hints.length, 0);
  }
});

test("allows WITH, SHOW, DESCRIBE, EXPLAIN queries and reports optimization hints on telemetry.events", () => {
  const res = validateReadOnlySql("WITH x AS (SELECT 1) SELECT * FROM telemetry.events LIMIT 5");
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.leadingKeyword, "WITH");
    assert.ok(res.hints.some((h) => h.includes("telemetry.otel_logs")));
  }
  assert.equal(validateReadOnlySql("SHOW TABLES FROM telemetry").ok, true);
  assert.equal(validateReadOnlySql("DESCRIBE TABLE telemetry.otel_logs").ok, true);
  assert.equal(validateReadOnlySql("EXPLAIN indexes = 1 SELECT count() FROM telemetry.otel_logs").ok, true);
});

test("blocks multi-statement smuggling, mutations, comments hiding DDL, and external table functions", () => {
  const blocked = [
    "SELECT 1; DROP TABLE telemetry.otel_logs",
    "DROP TABLE telemetry.otel_logs",
    "INSERT INTO sandbox.x VALUES (1)",
    "ALTER TABLE telemetry.otel_logs DELETE WHERE 1",
    "SYSTEM RELOAD DICTIONARIES",
    "SELECT * FROM url('http://169.254.169.254/latest/meta-data/', 'RawBLOB')",
    "SELECT * FROM remote('internal:9000', telemetry.otel_logs)",
    "SELECT * FROM file('/etc/passwd', 'LineAsString')",
    "SELECT * FROM s3('https://example.com/a.parquet')",
    "SELECT 1 FORMAT TabSeparated",
    "SELECT 1 SETTINGS max_memory_usage = 99999999999",
    "/* comment */ DELETE FROM sandbox.x",
    "SELECT 1 INTO OUTFILE '/tmp/x'",
  ];
  for (const sql of blocked) {
    const res = validateReadOnlySql(sql);
    assert.equal(res.ok, false, `Expected blocked: ${sql}`);
  }
});

test("allows semicolons and keywords inside string literals", () => {
  const res = validateReadOnlySql("SELECT count() FROM telemetry.otel_logs WHERE Event = 'drop;delete' AND toDate(Timestamp) = today()");
  assert.equal(res.ok, true);
});
