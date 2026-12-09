import assert from "node:assert/strict";
import { test } from "node:test";
import { mintSignedMcpToken, verifySignedMcpToken } from "./mcp-token.ts";

const SECRET = "test-secret-key-for-mcp-signing-32-chars";

test("mints and verifies a valid admin MCP token", () => {
  const now = 1_800_000_000_000;
  const { token, expiresAt } = mintSignedMcpToken("Admin@Ardia.dev", 3600, SECRET, now);
  assert.ok(token.startsWith("ardia_mcp_"));
  assert.equal(expiresAt, now + 3_600_000);
  const verified = verifySignedMcpToken(token, SECRET, now + 10_000);
  assert.ok(verified);
  assert.equal(verified?.sub, "admin@ardia.dev");
  assert.equal(verified?.scope, "ch:read");
});

test("rejects expired, tampered, wrong-secret, and malformed tokens", () => {
  const now = 1_800_000_000_000;
  const { token } = mintSignedMcpToken("admin@ardia.dev", 600, SECRET, now);
  assert.equal(verifySignedMcpToken(token, SECRET, now + 601_000), null);
  assert.equal(verifySignedMcpToken(token, "wrong-secret", now + 1000), null);
  assert.equal(verifySignedMcpToken(`${token}x`, SECRET, now + 1000), null);
  assert.equal(verifySignedMcpToken("not-a-token", SECRET, now + 1000), null);
});
