import { execute, query, queryOne } from "@plutomis/db";
import { cleanPostedTitle } from "../lib/posted-title.js";
import { likePattern, roleKey } from "../lib/job-roles.js";

const CHUNK = 200;

/** Distinct companies that must post a title before it joins the list on its own. 0 turns automatic promotion off. */
export const autoApproveMinCompanies = () => {
    const raw = process.env.JOB_ROLES_AUTO_APPROVE_MIN_COMPANIES;
    const n = raw === undefined || raw === "" ? 5 : Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 5;
};

export interface Sighting {
    title: unknown;
    /** A company id or board slug, so that "how many companies post this title" can be counted. */
    companyRef: unknown;
}

/**
 * Records posted titles as sightings (cleaned to the role behind them). Best effort: it never throws, so a failure here cannot
 * affect a leads run or a harvest. Returns how many distinct (role, company) pairs were stored.
 */
export async function recordSightings(items: Sighting[], source: string): Promise<number> {
    try {
        const batch = new Map<string, { key: string; title: string; ref: string; count: number }>();
        for (const item of items) {
            const role = cleanPostedTitle(item.title);
            const ref = String(item.companyRef ?? "").slice(0, 80);
            if (!role || !ref) continue;
            const id = `${role.key}\u0000${ref}`;
            const existing = batch.get(id);
            if (existing) existing.count++;
            else batch.set(id, { key: role.key, title: role.title, ref, count: 1 });
        }
        const rows = [...batch.values()];
        const now = new Date();
        for (let i = 0; i < rows.length; i += CHUNK) {
            const part = rows.slice(i, i + CHUNK);
            await execute(
                `INSERT INTO job_title_sightings (title_key, company_ref, source, title, seen_count, first_seen, last_seen)
                 VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}
                 ON DUPLICATE KEY UPDATE seen_count = seen_count + VALUES(seen_count), last_seen = VALUES(last_seen)`,
                part.flatMap((r) => [r.key, r.ref, source, r.title, r.count, now, now]),
            );
        }
        return rows.length;
    } catch {
        return 0;
    }
}

/** A title that is already decided: on the shared list, or turned down by an admin. */
const DECIDED = `EXISTS (SELECT 1 FROM job_roles r WHERE r.title_key = s.title_key AND r.scope_key = '' AND r.status IN ('approved', 'rejected'))`;

/** Sightings not yet on the list or turned down, grouped by role, the most widely posted first. */
export async function listSightings(opts: { q?: string; minCompanies?: number; limit?: number; offset?: number }) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const offset = Math.max(opts.offset ?? 0, 0);
    const min = Math.max(opts.minCompanies ?? 1, 1);
    const key = roleKey(opts.q ?? "");
    const filter = key ? " AND s.title_key LIKE ?" : "";
    const args = key ? [likePattern(key, "contains")] : [];
    const items = await query(
        `SELECT s.title_key AS \`key\`, MIN(s.title) AS title, COUNT(DISTINCT s.company_ref) AS companies, SUM(s.seen_count) AS seen,
                GROUP_CONCAT(DISTINCT s.source ORDER BY s.source) AS sources, MAX(s.last_seen) AS last_seen
           FROM job_title_sightings s WHERE NOT ${DECIDED}${filter}
          GROUP BY s.title_key HAVING companies >= ? ORDER BY companies DESC, seen DESC, title ASC LIMIT ? OFFSET ?`,
        [...args, min, limit, offset],
    );
    const total = await queryOne(
        `SELECT COUNT(*) AS n FROM (SELECT s.title_key FROM job_title_sightings s WHERE NOT ${DECIDED}${filter} GROUP BY s.title_key HAVING COUNT(DISTINCT s.company_ref) >= ?) t`,
        [...args, min],
    );
    return { items, total: Number(total?.n ?? 0) };
}

/** Marks pending suggestions as merged when the same role is now on the shared list. */
export async function mergePendingIntoApproved(adminId: string | null): Promise<number> {
    const res: any = await execute(
        `UPDATE job_roles p JOIN job_roles a ON a.title_key = p.title_key AND a.scope_key = '' AND a.status = 'approved'
            SET p.status = 'merged', p.reviewed_by = ?, p.reviewed_at = ? WHERE p.status = 'pending'`,
        [adminId, new Date()],
    );
    return Number(res?.affectedRows ?? 0);
}

/** Puts sightings that enough different companies post on the shared list. Returns how many roles were added. */
export async function promoteSightings(minCompanies: number): Promise<number> {
    if (!(minCompanies >= 1)) return 0;
    const now = new Date();
    const res: any = await execute(
        `INSERT IGNORE INTO job_roles (id, title, title_key, job_family, source, status, scope_key, reviewed_at, created_at)
         SELECT UUID(), MIN(s.title), s.title_key, NULL, 'seen', 'approved', '', ?, ?
           FROM job_title_sightings s WHERE NOT ${DECIDED}
          GROUP BY s.title_key HAVING COUNT(DISTINCT s.company_ref) >= ?`,
        [now, now, Math.floor(minCompanies)],
    );
    const added = Number(res?.affectedRows ?? 0);
    if (added > 0) await mergePendingIntoApproved(null);
    return added;
}

/** An admin's decision on sightings: add them to the list (with an optional family) or dismiss them for good. */
export async function reviewSightings(action: "approve" | "dismiss", keys: string[], adminId: string, jobFamily?: unknown): Promise<number> {
    const unique = [...new Set(keys.map(String).filter(Boolean))].slice(0, 200);
    if (unique.length === 0) return 0;
    const family = typeof jobFamily === "string" && jobFamily.trim() ? jobFamily.trim().slice(0, 60) : null;
    const now = new Date();
    const res: any = await execute(
        `INSERT IGNORE INTO job_roles (id, title, title_key, job_family, source, status, scope_key, reviewed_by, reviewed_at, created_at)
         SELECT UUID(), MIN(s.title), s.title_key, ?, 'seen', ?, '', ?, ?, ? FROM job_title_sightings s
          WHERE s.title_key IN (${unique.map(() => "?").join(",")}) AND NOT ${DECIDED} GROUP BY s.title_key`,
        [action === "approve" ? family : null, action === "approve" ? "approved" : "rejected", adminId, now, now, ...unique],
    );
    if (action === "approve") await mergePendingIntoApproved(adminId);
    return Number(res?.affectedRows ?? 0);
}

/** Numbers for the admin page: sightings, distinct roles, probed boards, and when the last harvest ran. */
export async function sightingStats() {
    const s = await queryOne("SELECT COUNT(DISTINCT title_key) AS titles, COUNT(*) AS pairs, MAX(last_seen) AS last_seen FROM job_title_sightings");
    const p = await queryOne("SELECT SUM(status = 'found') AS found, COUNT(*) AS probed, MAX(checked_at) AS last_probe FROM job_board_probe");
    return {
        titles: Number(s?.titles ?? 0),
        pairs: Number(s?.pairs ?? 0),
        last_seen: s?.last_seen ?? null,
        boards_found: Number(p?.found ?? 0),
        boards_probed: Number(p?.probed ?? 0),
        last_harvest_at: p?.last_probe ?? null,
    };
}
