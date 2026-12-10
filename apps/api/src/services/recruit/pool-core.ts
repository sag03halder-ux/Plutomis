/**
 * The talent pool's low-level pieces (migration 121, agency mode only): one row per person per workspace in recruit_people, keyed by the same LinkedIn
 * identity as recruit_candidates.profile_key, with an owner and the last time anyone touched them. jobs.service calls these only in agency mode, so an
 * in-house workspace never writes a pool row. No LinkedIn call, no AI.
 *
 * Ownership is a warning, never a block: whoever adds a person first owns them; when a colleague adds or contacts someone already owned, the answer
 * names the owner and the last touch, and the work goes ahead.
 */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import type { CrmContext } from "../crm/common.js";
import type { CandidateProfile } from "./profile.js";

const marks = (xs: unknown[]) => xs.map(() => "?").join(",");
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

export interface PoolOwner { profile_key: string; person_id: string; owner_id: string | null; last_touched_at: string | null; last_touched_by: string | null }

/** Who owns each of these people (only people already in the pool are returned). */
export async function ownersFor(ctx: Pick<CrmContext, "workspaceId">, keys: string[]): Promise<Map<string, PoolOwner>> {
    const out = new Map<string, PoolOwner>();
    const uniq = [...new Set(keys.filter(Boolean))];
    for (let i = 0; i < uniq.length; i += 500) {
        const part = uniq.slice(i, i + 500);
        const rows = await query<any>(`SELECT id, profile_key, owner_id, last_touched_at, last_touched_by FROM recruit_people WHERE workspace_id = ? AND profile_key IN (${marks(part)})`, [ctx.workspaceId, ...part]);
        for (const r of rows) out.set(String(r.profile_key), { profile_key: String(r.profile_key), person_id: String(r.id), owner_id: r.owner_id ?? null, last_touched_at: iso(r.last_touched_at), last_touched_by: r.last_touched_by ?? null });
    }
    return out;
}

/** The people of `owners` who belong to someone else than the actor: the warning the recruiter sees. */
export function ownedByOthers(owners: Map<string, PoolOwner>, actorId: string, names: Map<string, string>) {
    return [...owners.values()]
        .filter((o) => o.owner_id && o.owner_id !== actorId)
        .map((o) => ({ person_id: o.person_id, name: names.get(o.profile_key) ?? null, owner_id: o.owner_id, last_touched_at: o.last_touched_at }));
}

/**
 * Puts people in the pool: new people are owned by the actor; people already there keep their owner and get the newer profile facts. Every one of them
 * is marked as touched now by the actor.
 */
export async function upsertPoolPeople(ctx: CrmContext, people: CandidateProfile[], keyOf: (p: CandidateProfile) => string): Promise<void> {
    for (const p of people) {
        const key = keyOf(p);
        if (!key) continue;
        await execute(
            `INSERT INTO recruit_people (id, workspace_id, profile_key, profile_id, public_id, name, headline, location, current_company, current_title, profile_url, picture_url, open_to_work, profile_json, owner_id, last_touched_at, last_touched_by, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), ?, ?)
             ON DUPLICATE KEY UPDATE name = VALUES(name), headline = COALESCE(VALUES(headline), headline), location = COALESCE(VALUES(location), location),
               current_company = COALESCE(VALUES(current_company), current_company), current_title = COALESCE(VALUES(current_title), current_title),
               profile_url = COALESCE(VALUES(profile_url), profile_url), picture_url = COALESCE(VALUES(picture_url), picture_url), open_to_work = VALUES(open_to_work),
               profile_json = COALESCE(VALUES(profile_json), profile_json), last_touched_at = NOW(3), last_touched_by = VALUES(last_touched_by)`,
            [
                randomUUID(), ctx.workspaceId, key, p.profile_id, p.public_id, p.name, p.headline || null, p.location || null, p.current_company || null, p.current_title || null,
                p.profile_url, p.picture_url, p.open_to_work ? 1 : 0, JSON.stringify(p).slice(0, 60000), ctx.userId, ctx.userId, ctx.userId,
            ],
        );
    }
}

/** Marks these people (by profile key) as touched now by the actor. People not in the pool are left alone. */
export async function touchPeople(ctx: CrmContext, keys: string[]): Promise<void> {
    const uniq = [...new Set(keys.filter(Boolean))];
    for (let i = 0; i < uniq.length; i += 500) {
        const part = uniq.slice(i, i + 500);
        await execute(`UPDATE recruit_people SET last_touched_at = NOW(3), last_touched_by = ? WHERE workspace_id = ? AND profile_key IN (${marks(part)})`, [ctx.userId, ctx.workspaceId, ...part]);
    }
}

/** Marks a client as touched now by the actor. */
export async function touchClient(ctx: CrmContext, clientId: string | null | undefined): Promise<void> {
    if (!clientId) return;
    await execute("UPDATE recruit_clients SET last_touched_at = NOW(3), last_touched_by = ? WHERE id = ? AND workspace_id = ?", [ctx.userId, clientId, ctx.workspaceId]);
}

/**
 * Fills the pool from the candidates already in the workspace's jobs: each person once, owned by whoever added them first. Re-runnable (the unique key
 * skips people already in the pool, and their owner is never changed). Returns how many people were added.
 */
export async function syncPoolFromCandidates(ctx: Pick<CrmContext, "workspaceId">): Promise<number> {
    const res: any = await execute(
        `INSERT IGNORE INTO recruit_people (id, workspace_id, profile_key, profile_id, public_id, name, headline, location, current_company, current_title, profile_url, picture_url, open_to_work, profile_json, tags_json, owner_id, last_touched_at, last_touched_by, created_by, created_at)
         SELECT UUID(), workspace_id, profile_key, profile_id, public_id, name, headline, location, current_company, current_title, profile_url, picture_url, open_to_work, profile_json, NULL, created_by, updated_at, created_by, created_by, created_at
         FROM recruit_candidates WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`,
        [ctx.workspaceId],
    );
    return Number(res?.affectedRows ?? 0);
}
