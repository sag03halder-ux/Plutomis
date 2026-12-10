import crypto from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { likePattern, normalizeRoleTitle, roleKey } from "../lib/job-roles.js";

/** How many roles one workspace may suggest in a day, and how many may wait for review at once. */
const DAILY_LIMIT = 30;
const PENDING_LIMIT = 200;
export const SUGGEST_MIN_LENGTH = 2;

export interface RoleSuggestion {
    title: string;
    job_family: string | null;
    /** "approved" is on the shared list; "pending" is this workspace's own suggestion, still waiting for an admin. */
    status: "approved" | "pending";
}

/**
 * Role names for the autocomplete: the approved list plus this workspace's own pending suggestions, best match first (exact, then
 * starts with, then shorter names). Never throws: the form works without suggestions.
 */
export async function suggestRoles(text: string, workspaceId: string, limit = 10): Promise<RoleSuggestion[]> {
    const key = roleKey(text);
    if (key.length < SUGGEST_MIN_LENGTH) return [];
    try {
        const rows = (await query(
            `SELECT title, job_family, status FROM job_roles
              WHERE (status = 'approved' OR (status = 'pending' AND workspace_id = ?)) AND title_key LIKE ?
              ORDER BY (title_key = ?) DESC, (title_key LIKE ?) DESC, (status = 'approved') DESC, CHAR_LENGTH(title_key) ASC, title_key ASC
              LIMIT ?`,
            [workspaceId, likePattern(key, "contains"), key, likePattern(key, "prefix"), Math.min(Math.max(limit, 1), 25)],
        )) as any[] | undefined;
        return (rows ?? []).map((r) => ({ title: String(r.title), job_family: r.job_family ?? null, status: r.status === "pending" ? "pending" : "approved" }));
    } catch {
        return [];
    }
}

export type SubmitResult =
    | { result: "invalid" }
    | { result: "limit" }
    | { result: "on_list"; title: string }
    | { result: "already_suggested"; title: string }
    | { result: "declined"; title: string }
    | { result: "created"; title: string };

/**
 * A workspace's suggestion of a role name. It goes on the shared list only when an admin approves it; the workspace's own keyword works
 * either way, so a refusal here never blocks anything.
 */
export async function submitRole(raw: unknown, who: { workspaceId: string; userId: string | null }): Promise<SubmitResult> {
    const role = normalizeRoleTitle(raw);
    if (!role) return { result: "invalid" };

    const approved = await queryOne("SELECT title FROM job_roles WHERE title_key = ? AND scope_key = '' AND status = 'approved' LIMIT 1", [role.key]);
    if (approved) return { result: "on_list", title: String(approved.title) };

    const own = await queryOne("SELECT title, status FROM job_roles WHERE title_key = ? AND scope_key = ? LIMIT 1", [role.key, who.workspaceId]);
    if (own) return own.status === "rejected" ? { result: "declined", title: String(own.title) } : { result: "already_suggested", title: String(own.title) };

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const today = await queryOne("SELECT COUNT(*) AS n FROM job_roles WHERE workspace_id = ? AND source = 'user' AND created_at > ?", [who.workspaceId, since]);
    const waiting = await queryOne("SELECT COUNT(*) AS n FROM job_roles WHERE workspace_id = ? AND status = 'pending'", [who.workspaceId]);
    if (Number(today?.n ?? 0) >= DAILY_LIMIT || Number(waiting?.n ?? 0) >= PENDING_LIMIT) return { result: "limit" };

    await execute(
        `INSERT IGNORE INTO job_roles (id, title, title_key, source, status, scope_key, workspace_id, submitted_by, created_at)
         VALUES (?, ?, ?, 'user', 'pending', ?, ?, ?, ?)`,
        [crypto.randomUUID(), role.title, role.key, who.workspaceId, who.workspaceId, who.userId, new Date()],
    );
    return { result: "created", title: role.title };
}

/**
 * Suggests every keyword of a sheet's ICP that is not on the list yet. Best effort: it never throws and never blocks the sheet, which
 * works the same whatever happens to the suggestions.
 */
export async function suggestKeywords(keywords: unknown, who: { workspaceId: string; userId: string | null }): Promise<number> {
    if (!Array.isArray(keywords)) return 0;
    let created = 0;
    for (const keyword of keywords.slice(0, 10)) {
        try {
            if ((await submitRole(keyword, who)).result === "created") created++;
        } catch {
            // a failed suggestion is dropped
        }
    }
    return created;
}
