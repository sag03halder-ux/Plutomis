import crypto from "node:crypto";
import { requestIp } from "./geo.js";
import { extractBearerToken } from "../auth/mcp-oauth.js";

/** Addresses the Plutomis MCP server calls the API from (MCP_SERVER_IPS, comma list). Empty = none. */
export function mcpServerIps(env: NodeJS.ProcessEnv = process.env): string[] {
    return String(env.MCP_SERVER_IPS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * The key of the global rate limiter (server.ts): the visitor IP, as always.
 *
 * Exception: every call the MCP server makes for its users arrives from one address, so all connected users would share one bucket. When the
 * caller's IP is listed in MCP_SERVER_IPS AND the request carries a well-formed `Authorization: Bearer <token>`, the key is `mcp:` plus the first 16
 * hex characters of sha256(token), one bucket per token. In every other case (variable empty, IP not listed, no or malformed bearer) the key is the
 * IP exactly as before, so a caller outside the list can never pick its own bucket by sending random tokens. The token is hashed, never stored or logged.
 */
export function globalRateLimitKey(request: any, env: NodeJS.ProcessEnv = process.env, ipOf: (r: any) => string | null = requestIp): string {
    const ip = ipOf(request) ?? "unknown";
    const listed = mcpServerIps(env);
    if (listed.length === 0 || ip === "unknown" || !listed.includes(ip)) return ip;
    const token = extractBearerToken(request.headers?.authorization);
    if (!token) return ip;
    return `mcp:${crypto.createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
}
