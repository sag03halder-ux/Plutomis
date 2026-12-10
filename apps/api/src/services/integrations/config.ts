/**
 * Integrations hub configuration. Everything is read from the environment on each call (tests change it), and every
 * live behaviour is off unless its flag is set.
 *
 *   INTEGRATIONS_HUB_ENABLED         true  routes answer, adapters from INTEGRATIONS_OAUTH2_PROVIDERS are registered, the rate
 *                                          limiter is wired to Redis. Default off: nothing changes.
 *   INTEGRATIONS_HEALTH_SWEEP        true  (needs the hub flag) the periodic refresh-before-expiry and health-check sweep runs
 *   INTEGRATIONS_OAUTH2_PROVIDERS    comma list of provider names that use the generic OAuth2 refresh adapter; each one reads
 *                                          INTEGRATION_<NAME>_TOKEN_URL, _CLIENT_ID, _CLIENT_SECRET (see oauth2-adapter.ts)
 *   INTEGRATIONS_REFRESH_LEAD_SECONDS      refresh when the access token expires within this many seconds (default 600)
 *   INTEGRATIONS_SWEEP_INTERVAL_MS         sweep period (default 300000, minimum 30000)
 *   INTEGRATIONS_SWEEP_FIRST_DELAY_MS      delay before the first sweep after boot (default 120000)
 *   INTEGRATIONS_SWEEP_BATCH               connections handled per sweep (default 50, maximum 500)
 *   INTEGRATIONS_HEALTH_INTERVAL_SECONDS   minimum time between health checks of one connection (default 3600)
 *   INTEGRATIONS_RL_REDIS_TIMEOUT_MS       a rate limiter Redis call that takes longer counts as "Redis is down" (default 750)
 *   INTEGRATIONS_RL_UNAVAILABLE_RETRY_MS   what a denied caller is told to wait while Redis is down (default 5000)
 *   INTEGRATIONS_REDIS_PREFIX              prefix of every Redis key the hub uses (default "ih")
 */
import { envBool, envNumber, env } from "../../lib/env.js";

const clampInt = (v: number, min: number, max: number) => Math.min(Math.max(Math.trunc(v), min), max);

export const hubEnabled = (): boolean => envBool("INTEGRATIONS_HUB_ENABLED", false);
export const sweepEnabled = (): boolean => hubEnabled() && envBool("INTEGRATIONS_HEALTH_SWEEP", false);

export const refreshLeadSeconds = (): number => clampInt(envNumber("INTEGRATIONS_REFRESH_LEAD_SECONDS", 600), 30, 86_400);
export const sweepIntervalMs = (): number => clampInt(envNumber("INTEGRATIONS_SWEEP_INTERVAL_MS", 300_000), 30_000, 86_400_000);
export const sweepFirstDelayMs = (): number => clampInt(envNumber("INTEGRATIONS_SWEEP_FIRST_DELAY_MS", 120_000), 0, 3_600_000);
export const sweepBatch = (): number => clampInt(envNumber("INTEGRATIONS_SWEEP_BATCH", 50), 1, 500);
export const healthIntervalSeconds = (): number => clampInt(envNumber("INTEGRATIONS_HEALTH_INTERVAL_SECONDS", 3600), 60, 7 * 86_400);
export const limiterRedisTimeoutMs = (): number => clampInt(envNumber("INTEGRATIONS_RL_REDIS_TIMEOUT_MS", 750), 50, 10_000);
export const limiterUnavailableRetryMs = (): number => clampInt(envNumber("INTEGRATIONS_RL_UNAVAILABLE_RETRY_MS", 5000), 100, 600_000);
export const redisPrefix = (): string => (env("INTEGRATIONS_REDIS_PREFIX", "ih") as string).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "ih";

/** Lease for one refresh request. Longer than the adapter timeout so a slow provider never loses its lease mid-request. */
export const REFRESH_LEASE_MS = 120_000;
/** Consecutive transient refresh failures after which a connection shows as `error`. */
export const ERROR_AFTER_FAILURES = 5;
/** Back-off after a failed refresh: min(30 s * 2^n, 6 h). */
export const backoffMs = (failures: number): number => Math.min(30_000 * 2 ** Math.max(0, failures - 1), 6 * 3600_000);

export const PROVIDER_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
