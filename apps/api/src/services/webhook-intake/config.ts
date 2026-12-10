/**
 * Flags and limits of the inbound webhook intake. Every value is read from the environment when it is asked for (tests and
 * operators can change it without a restart, except the body cap, which Fastify fixes when the route is registered).
 *
 *   WEBHOOK_INTAKE_ENABLED         "true" opens POST/GET /api/v1/hooks/:provider/:endpointKey. Off (default): every request answers 404.
 *   WEBHOOK_INTAKE_DRAIN           "true" starts the periodic drain that processes stored deliveries. Off (default): no timer, no Redis call.
 *   WEBHOOK_INTAKE_MAX_BODY_BYTES  body cap, default 1 MiB, between 1 KiB and 8 MiB.
 *   WEBHOOK_INTAKE_IP_LIMIT        requests per minute per client IP (every request, signed or not), default 600.
 *   WEBHOOK_INTAKE_ENDPOINT_LIMIT  VERIFIED deliveries per minute per endpoint, default 3000.
 *   WEBHOOK_INTAKE_DRAIN_INTERVAL_MS (5000), WEBHOOK_INTAKE_DRAIN_BATCH (25), WEBHOOK_INTAKE_MAX_ATTEMPTS (8), WEBHOOK_INTAKE_RETENTION_DAYS (14),
 *   WEBHOOK_INTAKE_LEASE_SECONDS (300): how often, how many, how often a delivery is retried before it is dead, how long finished rows
 *   are kept, and after how long a claimed-but-unfinished row is taken over.
 */
type Env = NodeJS.ProcessEnv;

const truthy = (v: string | undefined) => v === "true" || v === "1";

export const intakeEnabled = (env: Env = process.env) => truthy(env.WEBHOOK_INTAKE_ENABLED);
export const drainEnabled = (env: Env = process.env) => truthy(env.WEBHOOK_INTAKE_DRAIN);

function int(v: string | undefined, def: number, min: number, max: number): number {
    const n = Number(v);
    return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(Math.max(Math.trunc(n), min), max) : def;
}

export const maxBodyBytes = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_MAX_BODY_BYTES, 1024 * 1024, 1024, 8 * 1024 * 1024);
export const ipLimitPerMinute = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_IP_LIMIT, 600, 1, 1_000_000);
export const endpointLimitPerMinute = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_ENDPOINT_LIMIT, 3000, 1, 1_000_000);
export const drainIntervalMs = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_DRAIN_INTERVAL_MS, 5000, 500, 3_600_000);
export const drainBatch = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_DRAIN_BATCH, 25, 1, 500);
export const maxAttempts = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_MAX_ATTEMPTS, 8, 1, 50);
export const retentionDays = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_RETENTION_DAYS, 14, 1, 365);
export const leaseSeconds = (env: Env = process.env) => int(env.WEBHOOK_INTAKE_LEASE_SECONDS, 300, 30, 86_400);
