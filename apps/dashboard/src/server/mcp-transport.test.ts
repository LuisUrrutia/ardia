import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyMessage, negotiateProtocolVersion, originAllowed, unsupportedProtocolHeader, wantsEventStream } from "./mcp-transport.ts";

const request = (headers: Record<string, string>, url = "http://127.0.0.1:3000/mcp") => new Request(url, { method: "POST", headers });

test("requests from another site's page are refused, same-site and non-browser clients pass", () => {
  assert.equal(originAllowed(request({})), true);
  assert.equal(originAllowed(request({ host: "dash.ardia.dev", origin: "https://dash.ardia.dev" })), true);
  assert.equal(originAllowed(request({ host: "127.0.0.1:3000", "x-forwarded-host": "dash.ardia.dev", origin: "https://dash.ardia.dev" })), true);
  assert.equal(originAllowed(request({ host: "dash.ardia.dev", origin: "https://evil.example" })), false);
  assert.equal(originAllowed(request({ host: "dash.ardia.dev", origin: "null" })), false);
  assert.equal(originAllowed(request({ host: "dash.ardia.dev", origin: "https://dash.ardia.dev.evil.example" })), false);
  assert.equal(originAllowed(request({ host: "dash.ardia.dev", origin: "https://tools.ardia.dev" }), ["https://tools.ardia.dev/"]), true);
});

test("protocol versions negotiate to a supported one and unknown headers are rejected", () => {
  assert.equal(negotiateProtocolVersion("2025-03-26"), "2025-03-26");
  assert.equal(negotiateProtocolVersion("2025-06-18"), "2025-06-18");
  assert.equal(negotiateProtocolVersion("1999-01-01"), "2025-06-18");
  assert.equal(negotiateProtocolVersion(undefined), "2025-06-18");
  assert.equal(unsupportedProtocolHeader(request({ "mcp-protocol-version": "2025-06-18" })), null);
  assert.equal(unsupportedProtocolHeader(request({})), null);
  assert.match(unsupportedProtocolHeader(request({ "mcp-protocol-version": "2030-01-01" })) ?? "", /Unsupported/);
});

test("a client opening an SSE stream with GET is detected so it gets 405", () => {
  assert.equal(wantsEventStream(new Request("http://x/mcp", { headers: { accept: "text/event-stream" } })), true);
  assert.equal(wantsEventStream(new Request("http://x/mcp", { headers: { accept: "application/json" } })), false);
});

test("every notification and client response is acknowledged without a reply, invalid messages get -32600", () => {
  assert.deepEqual(classifyMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), { kind: "notification" });
  assert.deepEqual(classifyMessage({ jsonrpc: "2.0", method: "notifications/roots/list_changed" }), { kind: "notification" });
  assert.deepEqual(classifyMessage({ jsonrpc: "2.0", id: 4, result: {} }), { kind: "response" });
  assert.deepEqual(classifyMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }), {
    kind: "request",
    request: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });
  assert.equal(classifyMessage(null).kind, "invalid");
  assert.equal(classifyMessage([1]).kind, "invalid");
  assert.equal(classifyMessage({ id: 1, method: "ping" }).kind, "invalid");
  assert.equal(classifyMessage({ jsonrpc: "2.0", id: { x: 1 }, method: "ping" }).kind, "invalid");
  assert.equal(classifyMessage({ jsonrpc: "2.0", id: 2, method: "ping", params: "x" }).kind, "invalid");
});
