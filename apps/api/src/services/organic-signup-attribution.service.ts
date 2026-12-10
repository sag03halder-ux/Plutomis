import { execute } from "@plutomis/db";

const dayInSeconds = 86400;

/** The app's production addresses that may send an organic signup (the website hands sign-ups to app.plutomis.com; app.plutomis.com still serves old links). */
const ORIGINS = new Set((process.env.APP_URL || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean));
export const isOrganicAttributionOrigin = (origin: unknown) => typeof origin === "string" && ORIGINS.has(origin);
const pathShape = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?)?$/;

export async function recordOrganicSignup(userId: string, body: unknown, now = Math.floor(Date.now() / 1000)) {
    if (!body || typeof body !== "object") return;
    const { landing, seenAt } = body as { landing?: unknown; seenAt?: unknown };
    if (typeof landing !== "string" || landing.length > 160 || !pathShape.test(landing)
        || typeof seenAt !== "number" || !Number.isSafeInteger(seenAt)
        || seenAt < now - dayInSeconds || seenAt > now) return;

    // Better Auth writes UTC wall time via the app pool. Interpret the stored
    // wall time in UTC, then store the resulting instant independently of DB timezone.
    // The primary key makes retries and repeat logins preserve the original attribution.
    await execute(`
        INSERT INTO organic_signup_attribution (auth_user_id, landing_path, signed_up_at)
        SELECT id, ?, FROM_UNIXTIME(TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', createdAt))
        FROM \`user\`
        WHERE id = ? AND createdAt >= TIMESTAMPADD(SECOND, ?, '1970-01-01 00:00:00') AND createdAt <= UTC_TIMESTAMP()
        ON DUPLICATE KEY UPDATE auth_user_id = organic_signup_attribution.auth_user_id
    `, [landing, userId, seenAt]);
}