/**
 * Provider adapters: what a channel module (or the generic OAuth2 adapter) tells the hub about a provider.
 *
 * A module registers one adapter per provider name at boot (`registerAdapter`). The hub never talks to a provider except
 * through its adapter, so a provider with no adapter is stored and read but never refreshed or health-checked.
 */
import type { ConnectionRecord } from "./connections.service.js";

/** One rate limit window. `limit` calls per `windowMs`. */
export interface WindowSpec {
    /** short label used in keys and messages, for example "1s" or "1d" */
    name: string;
    windowMs: number;
    limit: number;
}

/** What the provider allows. `provider` windows are shared by every account of the app, `account` windows apply per connection. */
export interface ProviderRateLimits {
    provider: WindowSpec[];
    account: WindowSpec[];
}

export interface RefreshInput {
    connection: ConnectionRecord;
    refreshToken: string;
    signal?: AbortSignal;
}

export interface RefreshResult {
    accessToken: string;
    /** seconds until the access token expires; defaults to 3600 when the provider says nothing */
    expiresInSeconds?: number;
    /** present only when the provider ROTATED the refresh token: it replaces the stored one in the same write */
    refreshToken?: string | null;
    /** seconds until the new refresh token expires, when the provider says so */
    refreshTokenExpiresInSeconds?: number | null;
    scopes?: string[];
}

export type HealthStatus = "healthy" | "degraded" | "unhealthy";

export interface HealthInput {
    connection: ConnectionRecord;
    /** null when the connection holds no usable access token */
    accessToken: string | null;
    signal?: AbortSignal;
}

export interface HealthResult {
    status: HealthStatus;
    /** short, secret-free */
    message?: string;
    /** true when the provider answered 401/403 for the token: the hub then forces one refresh */
    authFailed?: boolean;
}

export interface IntegrationAdapter {
    /** lower case provider name, [a-z0-9_-], at most 40 characters */
    readonly provider: string;
    readonly rateLimits: ProviderRateLimits;
    /** Exchange the refresh token for a new access token. Throw GrantRevokedError on invalid_grant, TransientProviderError for anything that may pass. */
    refresh(input: RefreshInput): Promise<RefreshResult>;
    /** One cheap authenticated call proving the token works. Never throws for an unhealthy answer: return it. */
    healthCheck(input: HealthInput): Promise<HealthResult>;
    /** Best effort revoke at the provider during disconnect. Returns true when the provider confirmed. */
    revoke?(input: { connection: ConnectionRecord; refreshToken: string | null; accessToken: string | null; signal?: AbortSignal }): Promise<boolean>;
    /** Per adapter override of INTEGRATIONS_REFRESH_LEAD_SECONDS. */
    refreshLeadSeconds?: number;
}

const adapters = new Map<string, IntegrationAdapter>();

/**
 * Largest `limit` of one window. The limiter is an exact sliding log that holds one sorted-set member per permit granted inside the window
 * (measured about 119 bytes each), so a window costs up to limit * 119 bytes per busy account: 5000 is about 595 KB, 100000 is about 12 MB.
 * Anything above this is almost certainly a typo (or should be a coarser window), and is refused at registration.
 */
export const MAX_WINDOW_LIMIT = 100_000;

/** The valid windows, or null when any entry is malformed (name, window length 100 ms .. 7 days, limit 1 .. MAX_WINDOW_LIMIT, at most 8). */
export function validateWindows(value: unknown): WindowSpec[] | null {
    if (!Array.isArray(value) || value.length > 8) return null;
    const out: WindowSpec[] = [];
    for (const w of value) {
        if (!w || typeof w !== "object") return null;
        const { name, windowMs, limit } = w as any;
        if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,16}$/.test(name)) return null;
        if (!Number.isInteger(windowMs) || windowMs < 100 || windowMs > 7 * 86_400_000) return null;
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_WINDOW_LIMIT) return null;
        out.push({ name, windowMs, limit });
    }
    return out;
}

/** Registers (or replaces) the adapter of a provider. Throws on a bad name or malformed rate limits. */
export function registerAdapter(adapter: IntegrationAdapter): void {
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(adapter.provider)) throw new Error(`Invalid provider name: ${adapter.provider}`);
    if (!validateWindows(adapter.rateLimits?.provider ?? []) || !validateWindows(adapter.rateLimits?.account ?? [])) {
        throw new Error(`Invalid rate limits for provider ${adapter.provider}: windows need a name, 100 ms to 7 days, and a limit of 1 to ${MAX_WINDOW_LIMIT}`);
    }
    adapters.set(adapter.provider, adapter);
}

export const getAdapter = (provider: string): IntegrationAdapter | null => adapters.get(provider) ?? null;
export const listAdapters = (): IntegrationAdapter[] => [...adapters.values()];
export const unregisterAdapter = (provider: string): void => { adapters.delete(provider); };
/** Tests only. */
export function resetAdaptersForTests(): void { adapters.clear(); }
