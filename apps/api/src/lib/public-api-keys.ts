/**
 * Workspace API keys: the pure parts (key format, hashing, scope names, limits).
 *
 * A key is `<prefix>_<43 random characters>` (32 random bytes, base64url). Only its SHA-256 is stored; the key is shown once. The scopes are the SAME
 * scopes the MCP OAuth tokens carry (auth/mcp-oauth.ts: MCP_SCOPE_READ, and MCP_SCOPE_WRITE which implies read) and are checked with the same
 * mcpScopeSatisfies, so there is one scope model for people, AI assistants and integrations. The prefix is configuration, not a brand
 * (PUBLIC_API_KEY_PREFIX, default "wsk"); keys made under another prefix keep working because lookup is by hash.
 */
import { createHash, randomBytes } from "node:crypto";
import { MCP_SCOPE_READ, MCP_SCOPE_WRITE, parseScopes, type McpPlutomisScope } from "../auth/mcp-oauth.js";

export const PUBLIC_SCOPE_READ: McpPlutomisScope = MCP_SCOPE_READ;
export const PUBLIC_SCOPE_WRITE: McpPlutomisScope = MCP_SCOPE_WRITE;

export const MAX_ACTIVE_KEYS_PER_WORKSPACE = 25;
export const MAX_KEY_NAME_LENGTH = 120;
export const MAX_KEY_LIFETIME_DAYS = 3650;

/** Both switches default OFF: nothing of the public API, the key routes or the webhooks answers until a flag is "true". */
export const envFlag = (name: string, env: NodeJS.ProcessEnv = process.env): boolean => String(env[name] ?? "").trim().toLowerCase() === "true";
export const publicApiEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => envFlag("PUBLIC_API_ENABLED", env);

export function keyPrefix(env: NodeJS.ProcessEnv = process.env): string {
    const raw = String(env.PUBLIC_API_KEY_PREFIX ?? "").trim().toLowerCase();
    return /^[a-z0-9]{2,8}$/.test(raw) ? raw : "wsk";
}

export const hashApiKey = (key: string): string => createHash("sha256").update(key).digest("hex");

export interface GeneratedKey {
    /** the whole key: returned to the caller once, never stored */
    key: string;
    /** the first characters, safe to show in a list */
    displayPrefix: string;
    hash: string;
}

export function generateApiKey(env: NodeJS.ProcessEnv = process.env): GeneratedKey {
    const key = `${keyPrefix(env)}_${randomBytes(32).toString("base64url")}`;
    return { key, displayPrefix: key.slice(0, keyPrefix(env).length + 1 + 6), hash: hashApiKey(key) };
}

/** A well-formed key shape (cheap check before any database lookup): letters, digits, `_` and `-` only, sensible length. */
export function looksLikeApiKey(token: string): boolean {
    return /^[a-z0-9]{2,8}_[A-Za-z0-9_-]{32,128}$/.test(token);
}

/**
 * What a caller may ask for: "read", "write" or the MCP scope names. "write" covers read. Returns the canonical scope list (what is stored), or null for
 * an unknown scope or an empty request. No input at all defaults to read only: a key never gets more than was asked for.
 */
export function normaliseScopes(input: unknown): string[] | null {
    const list = input === undefined || input === null ? ["read"] : Array.isArray(input) ? input : typeof input === "string" ? parseScopes(input) : null;
    if (!list || list.length === 0 || list.length > 4) return null;
    let write = false;
    let read = false;
    for (const s of list) {
        if (s === "write" || s === MCP_SCOPE_WRITE) write = true;
        else if (s === "read" || s === MCP_SCOPE_READ) read = true;
        else return null;
    }
    if (write) return [MCP_SCOPE_READ, MCP_SCOPE_WRITE];
    return read ? [MCP_SCOPE_READ] : null;
}

/** The short names a person reads: "write" (can change and read) or "read". */
export const scopeNames = (scopes: readonly string[]): string[] => (scopes.includes(MCP_SCOPE_WRITE) ? ["read", "write"] : scopes.includes(MCP_SCOPE_READ) ? ["read"] : []);

export function rateLimitPerMinute(env: NodeJS.ProcessEnv = process.env): number {
    const n = Number(env.PUBLIC_API_RATE_LIMIT_PER_MINUTE);
    return Number.isFinite(n) && n >= 1 ? Math.min(Math.trunc(n), 100_000) : 120;
}
