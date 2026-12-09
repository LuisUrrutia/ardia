import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_PREFIX = "ardia_mcp_";
const MAX_TTL_SECONDS = 90 * 86_400;
const MIN_TTL_SECONDS = 300;

export type McpTokenPayload = {
  v: 1;
  sub: string;
  scope: "ch:read";
  iat: number;
  exp: number;
};

function signingKey(secret: string): Buffer {
  return createHash("sha256").update(`ardia-dashboard-mcp-v1:${secret}`).digest();
}

export function mintSignedMcpToken(email: string, ttlSeconds: number, secret: string, nowMs = Date.now()): { token: string; expiresAt: number } {
  if (!secret) throw new Error("Server signing secret is not configured");
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes("@")) throw new Error("Invalid admin email");
  const ttl = Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.floor(ttlSeconds)));
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttl;
  const payload: McpTokenPayload = { v: 1, sub: normalizedEmail, scope: "ch:read", iat, exp };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", signingKey(secret)).update(encoded).digest("base64url");
  return { token: `${TOKEN_PREFIX}${encoded}.${sig}`, expiresAt: exp * 1000 };
}

export function verifySignedMcpToken(rawToken: string, secret: string, nowMs = Date.now()): McpTokenPayload | null {
  if (!secret || !rawToken.startsWith(TOKEN_PREFIX)) return null;
  const body = rawToken.slice(TOKEN_PREFIX.length);
  const dot = body.indexOf(".");
  if (dot <= 0 || dot !== body.lastIndexOf(".")) return null;
  const encoded = body.slice(0, dot);
  const providedSig = body.slice(dot + 1);
  if (!encoded || !providedSig) return null;
  const expectedSig = createHmac("sha256", signingKey(secret)).update(encoded).digest("base64url");
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<McpTokenPayload>;
    if (parsed.v !== 1 || parsed.scope !== "ch:read" || typeof parsed.sub !== "string" || !parsed.sub.includes("@")) return null;
    if (typeof parsed.exp !== "number" || typeof parsed.iat !== "number") return null;
    if (parsed.exp * 1000 <= nowMs) return null;
    return parsed as McpTokenPayload;
  } catch {
    return null;
  }
}
