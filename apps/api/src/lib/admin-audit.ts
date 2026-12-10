import { countAdminAudit } from "./ops-metrics.js";
import crypto from "node:crypto";
import { execute } from "@plutomis/db";

export interface AuditEntry {
    actorId?: string | null;
    actorEmail?: string | null;
    actorRole?: string | null;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    statusCode?: number | null;
    details?: unknown;
    ip?: string | null;
    userAgent?: string | null;
}

const SECRET_KEY = /pass|secret|token|key|authorization|cookie|otp|code/i;
const MAX_DETAILS = 2000;

/** A copy of a request body that is safe to keep: secret-looking fields are blanked, long text is cut, depth is limited. */
export function redactForAudit(value: unknown, depth = 0): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") return value.length > 200 ? `${value.slice(0, 200)}...` : value;
    if (typeof value !== "object") return value;
    if (depth >= 3) return "[nested]";
    if (Array.isArray(value)) return value.slice(0, 20).map((v) => redactForAudit(v, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : redactForAudit(v, depth + 1);
    return out;
}

/** Writes one audit row. Never throws: a failure to write the trail must not break the admin action it describes. */
export async function writeAdminAudit(entry: AuditEntry, log?: { warn?: (o: unknown, m: string) => void }): Promise<void> {
    countAdminAudit(entry.action, entry.statusCode);
    try {
        const details = entry.details === undefined ? null : JSON.stringify(redactForAudit(entry.details)).slice(0, MAX_DETAILS);
        await execute(
            `INSERT INTO admin_audit_log (id, actor_id, actor_email, actor_role, action, target_type, target_id, status_code, details, ip, user_agent, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                crypto.randomUUID(), entry.actorId ?? null, entry.actorEmail?.slice(0, 255) ?? null, entry.actorRole ?? null, entry.action.slice(0, 120),
                entry.targetType ?? null, entry.targetId?.slice(0, 80) ?? null, entry.statusCode ?? null, details, entry.ip?.slice(0, 64) ?? null,
                entry.userAgent?.slice(0, 255) ?? null, new Date(),
            ],
        );
    } catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err), action: entry.action }, "[ADMIN_AUDIT] could not write an audit row");
    }
}
