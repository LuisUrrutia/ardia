export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]!;
export const MAX_BATCH_MESSAGES = 16;

export type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params: Record<string, unknown>;
};

export type ClassifiedMessage =
  | { kind: "request"; request: JsonRpcRequest }
  | { kind: "notification" }
  | { kind: "response" }
  | { kind: "invalid"; id: string | number | null; message: string };

export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
}

export function unsupportedProtocolHeader(request: Request): string | null {
  const header = request.headers.get("mcp-protocol-version");
  if (!header || SUPPORTED_PROTOCOL_VERSIONS.includes(header)) return null;
  return `Unsupported MCP-Protocol-Version ${header}; supported: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}`;
}

function hostOf(value: string | null): string | null {
  if (!value) return null;
  const first = value.split(",")[0]!.trim().toLowerCase();
  return first || null;
}

export function originAllowed(request: Request, extraOrigins: string[] = []): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  const allowedHosts = new Set(
    [hostOf(request.headers.get("x-forwarded-host")), hostOf(request.headers.get("host")), new URL(request.url).host.toLowerCase()].filter(
      (host): host is string => Boolean(host),
    ),
  );
  if (allowedHosts.has(originUrl.host.toLowerCase())) return true;
  return extraOrigins.some((allowed) => allowed.trim().replace(/\/+$/, "").toLowerCase() === originUrl.origin.toLowerCase());
}

export function wantsEventStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").toLowerCase().includes("text/event-stream");
}

function validId(id: unknown): id is string | number | null {
  return id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

export function classifyMessage(raw: unknown): ClassifiedMessage {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "invalid", id: null, message: "Invalid Request: expected a JSON-RPC 2.0 object" };
  }
  const message = raw as Record<string, unknown>;
  const id = validId(message.id) ? message.id : null;
  if (message.jsonrpc !== "2.0") return { kind: "invalid", id, message: 'Invalid Request: jsonrpc must be "2.0"' };
  const hasId = "id" in message && message.id !== undefined;
  if (typeof message.method !== "string") {
    if (hasId && ("result" in message || "error" in message)) return { kind: "response" };
    return { kind: "invalid", id, message: "Invalid Request: method must be a string" };
  }
  if (!hasId) return { kind: "notification" };
  if (!validId(message.id)) return { kind: "invalid", id: null, message: "Invalid Request: id must be a string, number, or null" };
  const params = message.params;
  if (params !== undefined && (typeof params !== "object" || params === null)) {
    return { kind: "invalid", id, message: "Invalid Request: params must be an object or array" };
  }
  return {
    kind: "request",
    request: { jsonrpc: "2.0", id: message.id, method: message.method, params: (params ?? {}) as Record<string, unknown> },
  };
}
