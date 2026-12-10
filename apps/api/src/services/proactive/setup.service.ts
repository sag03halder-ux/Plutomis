/**
 * The setup score (migration 71): reads the facts from existing tables, computes the checklist with lib/setup-score.ts, caches the result per workspace for a
 * few minutes (so Today does not recompute on every load), and stores what a person skipped for now or chose on purpose (local calendar mode).
 * Every query filters by the verified workspace. The score never claims something is done that is not: each item is a fact from a table.
 */
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { getWorkspaceKeywords } from "../shared-keywords.service.js";
import { SETUP_ITEM_KEYS, SETUP_CARD_THRESHOLD, SKIP_DAYS, computeSetupScore, readSkipped, type SetupFacts, type SetupItemKey, type SetupScore } from "../../lib/setup-score.js";
import { ProactiveError, forbidden, notFound, num, optional, parseJson, type Db, type ProCtx } from "./common.js";

export const SETUP_CACHE_MS = 5 * 60_000;
const SOP_ROLES = ["sop", "playbook", "policy", "pricing", "faq", "icp", "brand_voice", "ai_instructions", "script"];

const hasWorkingDay = (raw: unknown): boolean => {
    const h = parseJson<any>(raw, null);
    if (!h || typeof h !== "object") return false;
    const days = h.days && typeof h.days === "object" ? h.days : h;
    return Object.values(days).some((d: any) => d && typeof d === "object" && d.active === true);
};
const hasFollowUp = (raw: unknown): boolean => {
    const list = parseJson<any>(raw, null);
    return Array.isArray(list) && list.some((m) => m && typeof m.message === "string" && m.message.trim().length > 0);
};
const listLen = (raw: unknown) => {
    const v = parseJson<any>(raw, []);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).length : 0;
};

export async function collectFacts(db: Db, workspaceId: string, choices: { calendar_local?: boolean } = {}): Promise<SetupFacts> {
    const ws = [workspaceId];
    const accounts = (await db.query(`SELECT COALESCE(status, 'active') AS status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?)`, ws)) as any[];
    const profile = await optional(() => db.queryOne(`SELECT what_we_do, what_we_sell, how_we_sell FROM business_profiles WHERE workspace_id = ? LIMIT 1`, ws), null);
    const segs = await optional(() => db.query(`SELECT titles FROM business_icp_segments WHERE workspace_id = ?`, ws), [] as any[]);
    const sops = await optional(() => db.queryOne(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN EXISTS (SELECT 1 FROM doc_ai_jobs j WHERE j.workspace_id = d.workspace_id AND j.doc_id = d.id) THEN 1 ELSE 0 END) AS tagged
           FROM docs d WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND d.doc_role IN (${SOP_ROLES.map(() => "?").join(",")})`,
        [workspaceId, ...SOP_ROLES],
    ), null);
    const anyDocs = await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL`, ws), { n: 0 });
    const brain = await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM brain_check_runs WHERE workspace_id = ? AND status = 'done'`, ws), { n: 0 });
    const bot = await optional(() => db.queryOne(
        `SELECT MAX(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published,
                MAX(CASE WHEN COALESCE(persona, '') <> '' OR COALESCE(instructions, '') <> '' OR COALESCE(goal, '') <> '' THEN 1 ELSE 0 END) AS configured
           FROM bot_configs WHERE workspace_id = ? AND scope = 'workspace'`, ws), null);
    const schedules = await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM availability_schedules WHERE workspace_id = ?`, ws), { n: 0 });
    const mtypes = await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM meeting_types WHERE workspace_id = ? AND is_active = 1 AND deleted_at IS NULL`, ws), { n: 0 });
    const cal = await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM calendar_connections WHERE workspace_id = ? AND status = 'active'`, ws), { n: 0 });
    const campaigns = (await db.query(`SELECT follow_up_messages, working_hours FROM campaigns WHERE workspace_id = ? AND status IN ('draft','active','running') ORDER BY updated_at DESC LIMIT 200`, ws)) as any[];
    const contentKeywords = await optional(() => getWorkspaceKeywords({ query: (sql, params) => db.query(sql, params ?? []) as Promise<any[]> }, workspaceId), [] as string[]);
    const inbox = await optional(() => db.queryOne(`SELECT COUNT(*) AS n FROM email_inbox_accounts WHERE workspace_id = ? AND enabled = 1`, ws), { n: 0 });
    const members = await listWorkspaceMembers(null, workspaceId).catch(() => []);
    const invites = await optional(() => db.queryOne(
        `SELECT COUNT(*) AS n FROM invitation i JOIN workspaces w ON w.organization_id COLLATE utf8mb4_unicode_ci = i.organizationId COLLATE utf8mb4_unicode_ci
          WHERE w.id = ? AND i.status = 'pending' AND i.expiresAt > NOW(3)`, ws), { n: 0 });

    const filled = ["what_we_do", "what_we_sell", "how_we_sell"].filter((k) => String(profile?.[k] ?? "").trim().length >= 10).length;
    return {
        accounts_total: accounts.length,
        accounts_healthy: accounts.filter((a) => String(a.status) === "active").length,
        profile_fields_filled: filled,
        profile_segments_with_titles: (segs as any[]).filter((s) => listLen(s.titles) > 0).length,
        sops_with_role_and_job: num(sops?.tagged),
        sops_total: num(sops?.total) + (num(sops?.total) === 0 ? num(anyDocs?.n) : 0),
        brain_check_runs: num(brain?.n),
        bot_configured: !!num(bot?.configured),
        bot_published: !!num(bot?.published),
        schedules: num(schedules?.n),
        active_meeting_types: num(mtypes?.n),
        calendar_connected: num(cal?.n) > 0,
        calendar_local_chosen: !!choices.calendar_local,
        campaigns_total: campaigns.length,
        campaigns_ready: campaigns.filter((c) => hasFollowUp(c.follow_up_messages) && hasWorkingDay(c.working_hours)).length,
        content_keywords: contentKeywords.length,
        email_inbox_connected: num(inbox?.n) > 0,
        team_members: members.length,
        pending_invitations: num(invites?.n),
    };
}

type StateRow = { cache_json: string | null; cached_at: any; skipped_json: string | null; choices_json: string | null };
const loadState = async (db: Db, ws: string): Promise<StateRow | null> => (await optional(() => db.queryOne(`SELECT cache_json, cached_at, skipped_json, choices_json FROM copilot_setup_state WHERE workspace_id = ? LIMIT 1`, [ws]), null)) as StateRow | null;

export type SetupView = SetupScore & { threshold: number; below_threshold: boolean; cached: boolean; card_closed: boolean; choices: { calendar_local: boolean } };

/** The setup score for a workspace. `fresh` skips the cache (after a person acts); the cache holds the computed score for a few minutes. */
export async function getSetupScore(db: Db, workspaceId: string, opts: { fresh?: boolean; now?: Date; cardClosed?: boolean } = {}): Promise<SetupView> {
    const now = opts.now ?? new Date();
    const st = await loadState(db, workspaceId);
    const choices = parseJson<{ calendar_local?: boolean }>(st?.choices_json, {});
    const skipped = readSkipped(st?.skipped_json, now);
    const cachedAt = st?.cached_at ? new Date(st.cached_at).getTime() : 0;
    let facts: SetupFacts | null = null;
    let cached = false;
    if (!opts.fresh && st?.cache_json && now.getTime() - cachedAt < SETUP_CACHE_MS) {
        const c = parseJson<{ facts?: SetupFacts } | null>(st.cache_json, null);
        if (c?.facts) { facts = c.facts; cached = true; }
    }
    if (!facts) {
        facts = await collectFacts(db, workspaceId, choices);
        await optional(() => db.execute(
            `INSERT INTO copilot_setup_state (workspace_id, cache_json, cached_at) VALUES (?, ?, NOW(3)) ON DUPLICATE KEY UPDATE cache_json = VALUES(cache_json), cached_at = NOW(3)`,
            [workspaceId, JSON.stringify({ facts })],
        ), null);
    }
    // the skips and choices are applied on every read, so skipping a step shows at once without recomputing the facts
    const score = computeSetupScore({ ...facts, calendar_local_chosen: !!choices.calendar_local }, skipped, now);
    return { ...score, threshold: SETUP_CARD_THRESHOLD, below_threshold: score.score < SETUP_CARD_THRESHOLD, cached, card_closed: !!opts.cardClosed, choices: { calendar_local: !!choices.calendar_local } };
}

export async function skipSetupItem(db: Db, ctx: ProCtx, key: string, skip: boolean, now = new Date()): Promise<void> {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot change the setup checklist.");
    if (!(SETUP_ITEM_KEYS as readonly string[]).includes(key)) throw notFound("Setup step");
    const st = await loadState(db, ctx.workspaceId);
    const skipped: Record<string, string> = { ...readSkipped(st?.skipped_json, now) };
    if (skip) skipped[key] = new Date(now.getTime() + SKIP_DAYS * 86_400_000).toISOString();
    else delete skipped[key];
    await db.execute(
        `INSERT INTO copilot_setup_state (workspace_id, skipped_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE skipped_json = VALUES(skipped_json)`,
        [ctx.workspaceId, JSON.stringify(skipped)],
    );
}

/** "Local calendar mode, chosen on purpose": admins and owners record it, and the calendar item counts as done until they undo it. */
export async function chooseLocalCalendar(db: Db, ctx: ProCtx, on: boolean): Promise<void> {
    if (ctx.role !== "owner" && ctx.role !== "admin") throw new ProactiveError(403, "forbidden", "Only workspace owners and admins can choose local calendar mode.");
    const st = await loadState(db, ctx.workspaceId);
    const choices = { ...parseJson<Record<string, boolean>>(st?.choices_json, {}), calendar_local: on };
    await db.execute(`INSERT INTO copilot_setup_state (workspace_id, choices_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE choices_json = VALUES(choices_json)`, [ctx.workspaceId, JSON.stringify(choices)]);
}
