/**
 * Moving a LinkedIn account to another workspace of the same person: the ONE place that does it.
 *
 * The explicit Move (POST /api/v1/linkedin-accounts/move) is the only way an account changes workspace. Connecting never moves one.
 *
 * The account and everything that belongs to it change workspace together, in ONE database transaction (all or nothing). Before anything is
 * written a plan is made from the same reads: what would move, what stays, and what blocks the move. A block means nothing is moved and the
 * reason is returned; nothing is guessed. A preview (`dryRun`) runs the same plan and counts with the same statements as a COUNT instead of
 * an UPDATE, then rolls back: it writes nothing.
 *
 * What moves, what stays and why: docs/linkedin-account-references.md ("Moving an account to another workspace") and the tables below.
 */
import { randomUUID } from "node:crypto";
import { getPool } from "@plutomis/db";
import { suppressionKeyHash } from "../services/bot/suppression.service.js";

const CHUNK = 1000;
const chunks = <T>(list: T[], size = CHUNK): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
};

// ── what is carried, what blocks, what stays ─────────────────────────────────────────────────────────────

type SetName = "leads" | "campaigns" | "sheets" | "account" | "accountAny" | "accountScope";
type Selector = { col: string; set: SetName; extra?: string };
export type CarrySpec = { table: string; selectors: Selector[]; why: string };

const byCampaign = (table: string, why: string): CarrySpec => ({ table, selectors: [{ col: "campaign_id", set: "campaigns" }], why });
const byLead = (table: string, why: string): CarrySpec => ({ table, selectors: [{ col: "lead_id", set: "leads" }], why });
const byCampaignOrLead = (table: string, why: string): CarrySpec => ({ table, selectors: [{ col: "campaign_id", set: "campaigns" }, { col: "lead_id", set: "leads" }], why });

/** Rows whose workspace_id changes with the account. They exist only because of the account, its campaigns, lists or leads. */
export const CARRIED_TABLES: CarrySpec[] = [
    // keyed by the account itself
    { table: "feed_automation_settings", selectors: [{ col: "linkedin_account_id", set: "account" }], why: "this account's content automation settings" },
    { table: "feed_activity", selectors: [{ col: "linkedin_account_id", set: "account" }], why: "what that automation did through the account" },
    { table: "scheduled_posts", selectors: [{ col: "linkedin_account_id", set: "account" }], why: "posts waiting to go out through the account" },
    { table: "generated_posts", selectors: [{ col: "linkedin_account_id", set: "account" }], why: "drafts and posts made for the account" },
    { table: "bot_account_switches", selectors: [{ col: "account_ref", set: "account" }], why: "the bot kill switch and restriction flag of the account: a paused or restricted account must not come back unpaused" },
    { table: "bot_counters_daily", selectors: [{ col: "scope_key", set: "accountScope" }], why: "today's automatic send count of the account, so the daily cap does not reset by moving" },
    // keyed by the account and the leads
    { table: "outbound_message_log", selectors: [{ col: "account_ref", set: "account" }, { col: "lead_id", set: "leads" }], why: "what was sent to these leads: the reply bot's duplicate and rate checks read it, so it must follow the leads" },
    { table: "bot_drafts", selectors: [{ col: "account_ref", set: "account" }, { col: "campaign_id", set: "campaigns" }, { col: "lead_id", set: "leads" }], why: "waiting reply drafts of these conversations" },
    { table: "pending_ai_replies", selectors: [{ col: "account_id", set: "accountAny" }, { col: "campaign_id", set: "campaigns" }, { col: "lead_id", set: "leads" }], why: "queued AI replies (older rows hold the Unipile id, so every id of the account is matched)" },
    { table: "lead_stage_events", selectors: [{ col: "account_id", set: "account" }, { col: "campaign_id", set: "campaigns" }, { col: "lead_sheet_id", set: "sheets" }, { col: "lead_id", set: "leads" }], why: "the funnel history of these leads and campaigns, so reports in the new workspace are complete" },
    // keyed by the campaigns
    byCampaign("bot_assist_pauses", "bot pauses of the campaign"),
    byCampaign("bot_configs", "the campaign's bot settings"),
    byCampaign("bot_config_versions", "history of the campaign's bot settings"),
    byCampaign("bot_knowledge_items", "bot answers written for the campaign"),
    byCampaign("bot_metrics_daily", "bot numbers of the campaign"),
    byCampaign("campaign_metrics", "campaign numbers"),
    byCampaign("experiment_arms", "message experiments of the campaign"),
    byCampaign("message_attachment_notices", "attachment notices of the campaign"),
    byCampaign("template_usage", "template use of the campaign"),
    // keyed by the campaigns and the leads
    byCampaignOrLead("bot_autonomy_events", "bot decisions about these leads"),
    byCampaignOrLead("bot_conversation_events", "conversation events of these leads"),
    byCampaignOrLead("bot_conversation_state", "the bot's state in these conversations"),
    byCampaignOrLead("bot_handoffs", "hand-offs to a person for these leads"),
    byCampaignOrLead("bot_review_samples", "reply reviews of these leads"),
    byCampaignOrLead("bot_scheduling_state", "booking conversation state of these leads"),
    byCampaignOrLead("bot_turns", "bot turns in these conversations"),
    byCampaignOrLead("follow_up_ai_messages", "AI follow-ups written for these leads"),
    byCampaignOrLead("intent_signals", "intent signals of these leads"),
    byCampaignOrLead("lead_recommendations", "recommendations for these leads"),
    byCampaignOrLead("message_attachment_holds", "attachment holds of these leads"),
    byCampaignOrLead("message_variations", "message variations written for these leads"),
    // keyed by the leads
    byLead("bot_lead_locks", "bot locks on these leads"),
    byLead("bot_scheduling_reminders", "booking reminders of these leads"),
    byLead("chat_webhook_events", "chat events of these leads"),
    byLead("inbox_conversation_preview", "the inbox previews of these leads' conversations"),
    byLead("key_phrases", "key phrases of these leads"),
    byLead("lead_profile_analysis", "profile analysis of these leads"),
    byLead("lead_profile_extras", "profile extras of these leads"),
    byLead("lead_scores", "scores of these leads"),
    byLead("lead_score_history", "score history of these leads"),
    // keyed by the lists
    { table: "import_runs", selectors: [{ col: "lead_sheet_id", set: "sheets" }], why: "import history of the moved lists" },
    { table: "extension_page_saves", selectors: [{ col: "lead_sheet_id", set: "sheets" }], why: "extension saves into the moved lists" },
    // the search index follows its objects so search in the old workspace does not offer what is gone
    { table: "search_index", selectors: [{ col: "entity_id", set: "leads", extra: "entity_type = 'lead'" }], why: "search entries of the moved leads" },
    { table: "search_index", selectors: [{ col: "entity_id", set: "campaigns", extra: "entity_type = 'campaign'" }], why: "search entries of the moved campaigns" },
    { table: "search_index", selectors: [{ col: "entity_id", set: "sheets", extra: "entity_type = 'lead_sheet'" }], why: "search entries of the moved lists" },
];

/** Records of other features that point at the moved things and cannot move with them. They refuse the move until a person resolves them. */
export const BLOCKING_TABLES: Array<CarrySpec & { label: string }> = [
    { table: "email_campaigns", label: "email sequences of the moved campaigns", selectors: [{ col: "campaign_id", set: "campaigns" }], why: "the sending mailbox stays in the old workspace" },
    { table: "email_sequence_enrollments", label: "leads enrolled in an email sequence", selectors: [{ col: "campaign_id", set: "campaigns" }, { col: "lead_id", set: "leads" }], why: "the sending mailbox stays in the old workspace" },
    { table: "fundraising_targets", label: "fundraising pipeline entries", selectors: [{ col: "lead_sheet_id", set: "sheets" }, { col: "lead_id", set: "leads" }], why: "the fundraising pipeline belongs to the workspace" },
    { table: "fundraising_stage_log", label: "fundraising stage history", selectors: [{ col: "lead_id", set: "leads" }], why: "the fundraising pipeline belongs to the workspace" },
    { table: "recruit_candidates", label: "recruiting candidates", selectors: [{ col: "lead_id", set: "leads" }], why: "recruiting jobs and clients belong to the workspace" },
    { table: "recruit_jobs", label: "recruiting jobs that use this account or a moved list", selectors: [{ col: "lead_sheet_id", set: "sheets" }, { col: "linkedin_account_id", set: "account", extra: "status <> 'closed'" }], why: "recruiting jobs and clients belong to the workspace" },
    { table: "career_contacts", label: "career contacts saved in a moved list", selectors: [{ col: "lead_sheet_id", set: "sheets" }], why: "career applications belong to the workspace" },
];

/** Records that keep pointing at a moved lead and stay where they are: workspace-level records with their own owner and parents. Counted in the preview. */
export const STAYS_BEHIND: Array<{ table: string; label: string; col: string; why: string }> = [
    { table: "bookings", label: "meetings", col: "lead_id", why: "a meeting belongs to the host's calendar and meeting type in the old workspace" },
    { table: "booking_links", label: "booking links", col: "lead_id", why: "a booking link belongs to a meeting type of the old workspace" },
    { table: "slot_holds", label: "held time slots", col: "lead_id", why: "tied to the old workspace's meeting types and calendars" },
    { table: "meeting_recordings", label: "meeting recordings", col: "lead_id", why: "recordings and their notes are the workspace's own records" },
    { table: "meeting_note_actions", label: "meeting note actions", col: "lead_id", why: "part of the meeting notes of the old workspace" },
    { table: "playbook_runs", label: "playbook runs", col: "lead_id", why: "playbooks are workspace automation with their own history" },
    { table: "playbook_actions", label: "playbook actions", col: "lead_id", why: "playbooks are workspace automation with their own history" },
    { table: "files", label: "files", col: "lead_id", why: "files live in the old workspace's folders" },
    { table: "email_threads", label: "email threads", col: "lead_id", why: "email threads live in the old workspace's mailboxes" },
    { table: "email_events", label: "email events", col: "lead_id", why: "email history of the old workspace's mailboxes" },
    { table: "email_replies", label: "email replies", col: "lead_id", why: "email history of the old workspace's mailboxes" },
];

export type MoveBlocker = { code: string; message: string; items?: Array<Record<string, unknown>> };
export type MoveCounts = {
    campaigns: number;
    leads: number;
    leadSheets: number;
    feedAutomationSettings: number;
    scheduledPosts: number;
    generatedPosts: number;
    feedActivity: number;
    /** Rows of the other carried tables (bot, replies, scores, history, search) added together. */
    otherRecords: number;
    /** Rows per carried table, only the tables that have any. */
    tables: Record<string, number>;
};
export type MovePlan = {
    account: { id: string; name: string | null };
    fromWorkspaceId: string;
    toWorkspaceId: string;
    canMove: boolean;
    blockers: MoveBlocker[];
    willMove: MoveCounts;
    /** Records that mention a moved lead and stay in the old workspace (see STAYS_BEHIND). */
    staysBehind: Record<string, number>;
    /** "Never contact" entries copied into the new workspace so a stop request still protects the lead there. The old ones stay. */
    copied: { suppressions: number };
};

export class MoveRefused extends Error {
    constructor(public status: number, public code: string, message: string, public blockers: MoveBlocker[] = []) {
        super(message);
    }
}

export type MoveOptions = {
    accountId: string;
    fromWorkspaceId: string;
    toWorkspaceId: string;
    dryRun: boolean;
    /** Test hook: called after each step of a real move; a throw here must roll everything back. */
    onStep?: (step: string) => void | Promise<void>;
};

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────

type Conn = { query: (sql: string, params?: unknown[]) => Promise<any>; beginTransaction: () => Promise<void>; commit: () => Promise<void>; rollback: () => Promise<void>; release: () => void };
const rowsOf = async (conn: Conn, sql: string, params: unknown[] = []): Promise<any[]> => (await conn.query(sql, params))[0] as any[];
const headerOf = async (conn: Conn, sql: string, params: unknown[] = []): Promise<{ affectedRows: number }> => (await conn.query(sql, params))[0] as any;
const noTable = (err: any) => err?.errno === 1146 || err?.code === "ER_NO_SUCH_TABLE";

function parseIdList(value: unknown): string[] {
    if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string" && v.length > 0);
    if (typeof value !== "string" || !value.trim()) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
    } catch {
        return [];
    }
}
/** Every account id a campaign or list names: the single column and the JSON list. */
const accountRefsOf = (row: any): string[] => [...new Set([...(row.linkedin_account_id ? [String(row.linkedin_account_id)] : []), ...parseIdList(row.linkedin_account_ids)])];

type Sets = Record<SetName, string[]>;

/** The statement for one selector: a COUNT for a preview, an UPDATE for the move. A row matched by an earlier selector is not counted twice. */
async function carry(conn: Conn, spec: { table: string; selectors: Selector[] }, sets: Sets, from: string, to: string, apply: boolean): Promise<number> {
    let total = 0;
    const prior: { cond: string; value: string[] }[] = [];
    const run = async (cond: string, params: unknown[]): Promise<number> => {
        try {
            if (apply) return (await headerOf(conn, `UPDATE \`${spec.table}\` SET workspace_id = ? WHERE workspace_id = ? AND ${cond}`, [to, from, ...params])).affectedRows;
            const r = await rowsOf(conn, `SELECT COUNT(*) AS n FROM \`${spec.table}\` WHERE workspace_id = ? AND ${cond}`, [from, ...params]);
            return Number(r[0]?.n ?? 0);
        } catch (err) {
            if (noTable(err)) return 0;
            throw err;
        }
    };
    const notPrior = () => (prior.length ? ` AND NOT (${prior.map((p) => p.cond).join(" OR ")})` : "");
    const small = spec.selectors.filter((s) => s.set !== "leads" && sets[s.set].length > 0);
    for (const s of small) {
        total += await run(`${s.col} IN (?)${s.extra ? ` AND ${s.extra}` : ""}${notPrior()}`, [sets[s.set], ...prior.map((p) => p.value)]);
        if (!s.extra) prior.push({ cond: `COALESCE(${s.col}, '') IN (?)`, value: sets[s.set] });
    }
    const lead = spec.selectors.find((s) => s.set === "leads");
    if (lead && sets.leads.length > 0) {
        for (const part of chunks(sets.leads)) total += await run(`${lead.col} IN (?)${lead.extra ? ` AND ${lead.extra}` : ""}${notPrior()}`, [part, ...prior.map((p) => p.value)]);
    }
    return total;
}

// ── the move ─────────────────────────────────────────────────────────────────────────────────────────────

export async function moveLinkedInAccount(opts: MoveOptions): Promise<MovePlan> {
    const conn = (await getPool().getConnection()) as unknown as Conn;
    try {
        await conn.beginTransaction();
        const plan = await planAndRun(conn, opts);
        if (opts.dryRun || !plan.canMove) {
            await conn.rollback();
            if (!opts.dryRun) throw refusalFor(plan);
            return plan;
        }
        await conn.commit();
        return plan;
    } catch (err) {
        try {
            await conn.rollback();
        } catch {
            /* already ended */
        }
        if (err instanceof MoveRefused) throw err;
        if ((err as any)?.code === "ER_DUP_ENTRY" || (err as any)?.errno === 1062) {
            throw new MoveRefused(409, "move_conflict", "The target workspace already has a record that clashes with this account, so nothing was moved. Nothing was changed.");
        }
        throw err;
    } finally {
        conn.release();
    }
}

export function refusalFor(plan: MovePlan): MoveRefused {
    const first = plan.blockers[0];
    const more = plan.blockers.length > 1 ? ` (and ${plan.blockers.length - 1} more reason${plan.blockers.length > 2 ? "s" : ""})` : "";
    return new MoveRefused(409, first?.code ?? "move_blocked", `${first?.message ?? "This account cannot be moved."}${more} Nothing was moved.`, plan.blockers);
}

async function planAndRun(conn: Conn, opts: MoveOptions): Promise<MovePlan> {
    const { accountId, fromWorkspaceId: from, toWorkspaceId: to, dryRun } = opts;
    const lock = dryRun ? "" : " FOR UPDATE";
    const blockers: MoveBlocker[] = [];

    // 1. the account (locked, so two moves of the same account queue up)
    const [account] = await rowsOf(conn, "SELECT * FROM linkedin_accounts WHERE id = ? AND removed_at IS NULL FOR UPDATE", [accountId]);
    if (!account) throw new MoveRefused(404, "account_not_found", "Account not found");
    if (account.workspace_id !== from) throw new MoveRefused(409, "account_moved", "This account is no longer in that workspace. Reload and try again.");

    // 2. the same LinkedIn person already has a row in the target workspace (live or removed): never merged here
    if (account.provider_id) {
        const clash = await rowsOf(conn, "SELECT id, removed_at, account_name FROM linkedin_accounts WHERE workspace_id = ? AND provider_id = ? AND id <> ?", [to, account.provider_id, account.id]);
        const live = clash.find((r) => !r.removed_at);
        if (live) {
            blockers.push({ code: "already_connected_in_target", message: "This LinkedIn account is already connected in the target workspace. Open that workspace, or disconnect the account there first.", items: [{ id: live.id, name: live.account_name ?? null }] });
        } else if (clash.length > 0) {
            blockers.push({ code: "removed_in_target", message: "The target workspace has a disconnected record of this same LinkedIn account. Reconnect it there, or ask support to delete that record, before moving this one. Records are never merged automatically.", items: clash.map((r) => ({ id: r.id, name: r.account_name ?? null })) });
        }
    }

    // 3. seats are counted per organization, and the bot pause of the old workspace must not be lost
    const [fromWs, toWs] = await Promise.all([rowsOf(conn, "SELECT organization_id, bot_paused FROM workspaces WHERE id = ?", [from]), rowsOf(conn, "SELECT organization_id, bot_paused FROM workspaces WHERE id = ?", [to])]);
    if ((fromWs[0]?.organization_id ?? null) !== (toWs[0]?.organization_id ?? null)) {
        blockers.push({ code: "different_organization", message: "The two workspaces belong to different organizations, and seats are counted per organization. Move the account between workspaces of the same organization." });
    }
    if (Number(fromWs[0]?.bot_paused ?? 0) === 1 && Number(toWs[0]?.bot_paused ?? 0) !== 1) {
        blockers.push({ code: "bot_paused_in_source", message: "The reply bot is paused in the current workspace but not in the target, so moving would let it answer again. Pause the bot in the target workspace first." });
    }

    // 4. the campaigns and lists that belong to the account, closed over their links
    const like = `%"${account.id}"%`;
    const campaigns = new Map<string, any>();
    const sheets = new Map<string, any>();
    const addCampaigns = async (where: string, params: unknown[]) => {
        for (const r of await rowsOf(conn, `SELECT id, name, linkedin_account_id, linkedin_account_ids, lead_sheet_id, email_account_id FROM campaigns WHERE workspace_id = ? AND ${where}`, [from, ...params])) if (!campaigns.has(r.id)) campaigns.set(r.id, r);
    };
    const addSheets = async (where: string, params: unknown[]) => {
        for (const r of await rowsOf(conn, `SELECT id, name, linkedin_account_id, linkedin_account_ids, campaign_id FROM lead_sheets WHERE workspace_id = ? AND ${where}`, [from, ...params])) if (!sheets.has(r.id)) sheets.set(r.id, r);
    };
    await addCampaigns("(linkedin_account_id = ? OR linkedin_account_ids LIKE ?)", [account.id, like]);
    for (const [id, r] of campaigns) if (!accountRefsOf(r).includes(account.id)) campaigns.delete(id);
    await addSheets("(linkedin_account_id = ? OR linkedin_account_ids LIKE ?)", [account.id, like]);
    for (const [id, r] of sheets) if (!accountRefsOf(r).includes(account.id)) sheets.delete(id);
    const settings = await rowsOf(conn, "SELECT id, lead_sheet_id FROM feed_automation_settings WHERE workspace_id = ? AND linkedin_account_id = ?", [from, account.id]);

    for (let round = 0; round < 10; round++) {
        const before = campaigns.size + sheets.size;
        const wantSheets = new Set<string>();
        const wantCampaigns = new Set<string>();
        for (const c of campaigns.values()) if (c.lead_sheet_id) wantSheets.add(c.lead_sheet_id);
        for (const s of settings) if (s.lead_sheet_id) wantSheets.add(s.lead_sheet_id);
        for (const s of sheets.values()) if (s.campaign_id) wantCampaigns.add(s.campaign_id);
        const noteLeadRefs = (rows: any[]) => {
            for (const r of rows) {
                if (r.campaign_id) wantCampaigns.add(r.campaign_id);
                if (r.lead_sheet_id) wantSheets.add(r.lead_sheet_id);
            }
        };
        if (campaigns.size) noteLeadRefs(await rowsOf(conn, "SELECT DISTINCT campaign_id, lead_sheet_id FROM leads WHERE workspace_id = ? AND campaign_id IN (?)", [from, [...campaigns.keys()]]));
        if (sheets.size) noteLeadRefs(await rowsOf(conn, "SELECT DISTINCT campaign_id, lead_sheet_id FROM leads WHERE workspace_id = ? AND lead_sheet_id IN (?)", [from, [...sheets.keys()]]));
        noteLeadRefs(await rowsOf(conn, "SELECT DISTINCT campaign_id, lead_sheet_id FROM leads WHERE workspace_id = ? AND assigned_account_id = ?", [from, account.id]));
        const newSheets = [...wantSheets].filter((id) => !sheets.has(id));
        if (newSheets.length) await addSheets("id IN (?)", [newSheets]);
        const newCampaigns = [...wantCampaigns].filter((id) => !campaigns.has(id));
        if (newCampaigns.length) await addCampaigns("id IN (?)", [newCampaigns]);
        if (sheets.size) await addCampaigns("lead_sheet_id IN (?)", [[...sheets.keys()]]);
        if (campaigns.size) await addSheets("campaign_id IN (?)", [[...campaigns.keys()]]);
        if (campaigns.size + sheets.size === before) break;
    }

    // 5. shared: a campaign or list that also uses another live account of the old workspace cannot move with this one
    const otherIds = new Set<string>();
    for (const row of [...campaigns.values(), ...sheets.values()]) for (const id of accountRefsOf(row)) if (id !== account.id) otherIds.add(id);
    const liveOthers = new Map<string, string | null>();
    if (otherIds.size) for (const r of await rowsOf(conn, "SELECT id, account_name FROM linkedin_accounts WHERE removed_at IS NULL AND id IN (?)", [[...otherIds]])) liveOthers.set(r.id, r.account_name ?? null);
    const sharedItems = (rows: Iterable<any>) => {
        const out: Array<Record<string, unknown>> = [];
        for (const row of rows) {
            const others = accountRefsOf(row).filter((id) => liveOthers.has(id));
            if (others.length) out.push({ id: row.id, name: row.name ?? null, otherAccounts: others.map((id) => ({ id, name: liveOthers.get(id) ?? null })) });
        }
        return out;
    };
    const sharedCampaigns = sharedItems(campaigns.values());
    if (sharedCampaigns.length) blockers.push({ code: "shared_campaign", message: `${sharedCampaigns.length} campaign${sharedCampaigns.length === 1 ? "" : "s"} also use${sharedCampaigns.length === 1 ? "s" : ""} another LinkedIn account. Remove this account from ${sharedCampaigns.length === 1 ? "it" : "them"}, or give ${sharedCampaigns.length === 1 ? "it" : "them"} only this account, then try again.`, items: sharedCampaigns });
    const sharedSheets = sharedItems(sheets.values());
    if (sharedSheets.length) blockers.push({ code: "shared_list", message: `${sharedSheets.length} list${sharedSheets.length === 1 ? "" : "s"} also use${sharedSheets.length === 1 ? "s" : ""} another LinkedIn account. Remove this account from ${sharedSheets.length === 1 ? "it" : "them"}, or give ${sharedSheets.length === 1 ? "it" : "them"} only this account, then try again.`, items: sharedSheets });
    const withEmail = [...campaigns.values()].filter((c) => c.email_account_id);
    if (withEmail.length) blockers.push({ code: "campaign_uses_mailbox", message: "A campaign that would move also sends from an email account, and email accounts stay in the current workspace. Take the mailbox off that campaign first.", items: withEmail.map((c) => ({ id: c.id, name: c.name ?? null })) });

    // 6. the leads: of the campaigns, of the lists, and the ones only assigned to this account
    const leadMap = new Map<string, string | null>();
    const leadQueries: Array<[string, unknown[]]> = [];
    if (campaigns.size) leadQueries.push(["campaign_id IN (?)", [[...campaigns.keys()]]]);
    if (sheets.size) leadQueries.push(["lead_sheet_id IN (?)", [[...sheets.keys()]]]);
    leadQueries.push(["assigned_account_id = ?", [account.id]]);
    for (const [cond, params] of leadQueries) for (const r of await rowsOf(conn, `SELECT id, profile_id FROM leads WHERE workspace_id = ? AND ${cond}${lock}`, [from, ...params])) leadMap.set(r.id, r.profile_id ?? null);
    const leadIds = [...leadMap.keys()];
    const elsewhere = new Map<string, number>();
    for (const [cond, params] of leadQueries.slice(0, -1)) {
        for (const r of await rowsOf(conn, `SELECT assigned_account_id AS a, COUNT(*) AS n FROM leads WHERE workspace_id = ? AND ${cond} AND assigned_account_id IS NOT NULL AND assigned_account_id <> ? GROUP BY assigned_account_id`, [from, ...params, account.id])) elsewhere.set(r.a, (elsewhere.get(r.a) ?? 0) + Number(r.n));
    }
    if (elsewhere.size) {
        const live = await rowsOf(conn, "SELECT id, account_name FROM linkedin_accounts WHERE removed_at IS NULL AND id IN (?)", [[...elsewhere.keys()]]);
        if (live.length) {
            const n = live.reduce((sum, r) => sum + (elsewhere.get(r.id) ?? 0), 0);
            blockers.push({ code: "leads_assigned_elsewhere", message: `${n} lead${n === 1 ? " is" : "s are"} in these lists or campaigns but assigned to another LinkedIn account. Reassign ${n === 1 ? "it" : "them"} first.`, items: live.map((r) => ({ id: r.id, name: r.account_name ?? null, leads: elsewhere.get(r.id) ?? 0 })) });
        }
    }

    // 7. records of other features that cannot move: refuse, with the counts
    const aliasRows = await rowsOf(conn, "SELECT unipile_account_id FROM linkedin_account_aliases WHERE account_row_id = ?", [account.id]);
    const sets: Sets = {
        leads: leadIds,
        campaigns: [...campaigns.keys()],
        sheets: [...sheets.keys()],
        account: [account.id],
        accountAny: [...new Set([account.id, account.account_id, ...aliasRows.map((r) => r.unipile_account_id)].filter((v): v is string => typeof v === "string" && v.length > 0))],
        accountScope: [`a:${account.id}`],
    };
    const blocking: Array<Record<string, unknown>> = [];
    for (const spec of BLOCKING_TABLES) {
        const n = await carry(conn, spec, sets, from, to, false);
        if (n > 0) blocking.push({ table: spec.table, what: spec.label, count: n });
    }
    if (blocking.length) blockers.push({ code: "used_by_other_features", message: `Other features still use these campaigns, lists or leads: ${blocking.map((b) => `${b.what} (${b.count})`).join(", ")}. Close or remove them first.`, items: blocking });

    // 8. counts of what would move, and what stays
    const tables: Record<string, number> = {};
    const counts: MoveCounts = { campaigns: campaigns.size, leads: leadIds.length, leadSheets: sheets.size, feedAutomationSettings: 0, scheduledPosts: 0, generatedPosts: 0, feedActivity: 0, otherRecords: 0, tables };
    const staysBehind: Record<string, number> = {};
    if (blockers.length === 0 || dryRun) {
        for (const spec of CARRIED_TABLES) {
            const n = dryRun ? await carry(conn, spec, sets, from, to, false) : 0;
            if (n) tables[spec.table] = (tables[spec.table] ?? 0) + n;
        }
        for (const s of STAYS_BEHIND) {
            let n = 0;
            for (const part of chunks(leadIds)) {
                try {
                    n += Number((await rowsOf(conn, `SELECT COUNT(*) AS n FROM \`${s.table}\` WHERE workspace_id = ? AND ${s.col} IN (?)`, [from, part]))[0]?.n ?? 0);
                } catch (err) {
                    if (!noTable(err)) throw err;
                }
            }
            if (n) staysBehind[s.table] = n;
        }
    }
    const toCopy = await suppressionsToCopy(conn, from, to, leadMap);

    const plan: MovePlan = {
        account: { id: account.id, name: account.account_name ?? null },
        fromWorkspaceId: from,
        toWorkspaceId: to,
        canMove: blockers.length === 0,
        blockers,
        willMove: counts,
        staysBehind,
        copied: { suppressions: toCopy.length },
    };
    if (dryRun || blockers.length) return finishCounts(plan);

    // 9. the real move, every statement inside the one transaction
    const step = async (name: string) => opts.onStep?.(name);
    for (const spec of CARRIED_TABLES) {
        const n = await carry(conn, spec, sets, from, to, true);
        if (n) tables[spec.table] = (tables[spec.table] ?? 0) + n;
        await step(`carried:${spec.table}`);
    }
    let movedLeads = 0;
    for (const [cond, params] of leadQueries) {
        // person_id and company_id point into the old workspace's contacts; cleared so the contact linker (cron:crm-link-leads) links them again in the new one
        movedLeads += (await headerOf(conn, `UPDATE leads SET workspace_id = ?, person_id = NULL, company_id = NULL, updated_at = NOW() WHERE workspace_id = ? AND ${cond}`, [to, from, ...params])).affectedRows;
    }
    if (movedLeads !== leadIds.length) throw new Error(`Move aborted: ${leadIds.length} leads were planned but ${movedLeads} changed`);
    await step("leads");
    if (campaigns.size) {
        const n = (await headerOf(conn, "UPDATE campaigns SET workspace_id = ?, updated_at = NOW() WHERE workspace_id = ? AND id IN (?)", [to, from, [...campaigns.keys()]])).affectedRows;
        if (n !== campaigns.size) throw new Error("Move aborted: a campaign changed while moving");
    }
    await step("campaigns");
    if (sheets.size) {
        const n = (await headerOf(conn, "UPDATE lead_sheets SET workspace_id = ?, updated_at = NOW() WHERE workspace_id = ? AND id IN (?)", [to, from, [...sheets.keys()]])).affectedRows;
        if (n !== sheets.size) throw new Error("Move aborted: a list changed while moving");
    }
    await step("lead_sheets");
    for (const row of toCopy) {
        await headerOf(
            conn,
            "INSERT IGNORE INTO contact_suppressions (id, workspace_id, key_kind, key_hash, provider_id, lead_id, reason, language, rule_id, source_message_id, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [randomUUID(), to, row.key_kind, row.key_hash, row.provider_id, row.lead_id, row.reason, row.language, row.rule_id, row.source_message_id, row.created_by_user_id, row.created_at],
        );
    }
    await step("suppressions");
    const moved = await headerOf(conn, "UPDATE linkedin_accounts SET workspace_id = ?, updated_at = NOW() WHERE id = ? AND workspace_id = ?", [to, account.id, from]);
    if (moved.affectedRows !== 1) throw new Error("Move aborted: the account changed while moving");
    await step("account");
    return finishCounts(plan);
}

function finishCounts(plan: MovePlan): MovePlan {
    const t = plan.willMove.tables;
    plan.willMove.feedAutomationSettings = t.feed_automation_settings ?? 0;
    plan.willMove.scheduledPosts = t.scheduled_posts ?? 0;
    plan.willMove.generatedPosts = t.generated_posts ?? 0;
    plan.willMove.feedActivity = t.feed_activity ?? 0;
    const named = plan.willMove.feedAutomationSettings + plan.willMove.scheduledPosts + plan.willMove.generatedPosts + plan.willMove.feedActivity;
    plan.willMove.otherRecords = Object.values(t).reduce((a, b) => a + b, 0) - named;
    return plan;
}

type SuppressionCopy = { key_kind: string; key_hash: string; provider_id: string | null; lead_id: string | null; reason: string; language: string | null; rule_id: string | null; source_message_id: string | null; created_by_user_id: string | null; created_at: Date };

/**
 * A "never contact" entry of a moved lead is copied into the new workspace (its key hash contains the workspace id, so it must be
 * computed again) and also stays in the old one, where other leads of the same person may still be. Copies that already exist are skipped.
 */
async function suppressionsToCopy(conn: Conn, from: string, to: string, leads: Map<string, string | null>): Promise<SuppressionCopy[]> {
    const found = new Map<string, SuppressionCopy>();
    const entries = [...leads.entries()];
    for (const part of chunks(entries)) {
        const ids = part.map(([id]) => id);
        const providers = [...new Set(part.map(([, p]) => p).filter((p): p is string => !!p))];
        let rows: any[] = [];
        try {
            rows = await rowsOf(
                conn,
                `SELECT key_kind, provider_id, lead_id, reason, language, rule_id, source_message_id, created_by_user_id, created_at FROM contact_suppressions WHERE workspace_id = ? AND lifted_at IS NULL AND ((key_kind = 'lead_id' AND lead_id IN (?))${providers.length ? " OR (key_kind = 'provider_id' AND provider_id IN (?))" : ""})`,
                providers.length ? [from, ids, providers] : [from, ids],
            );
        } catch (err) {
            if (noTable(err)) return [];
            throw err;
        }
        for (const r of rows) {
            const value = r.key_kind === "lead_id" ? r.lead_id : r.provider_id;
            if (!value) continue;
            const hash = suppressionKeyHash(to, r.key_kind, String(value));
            if (!found.has(hash)) found.set(hash, { ...r, key_hash: hash });
        }
    }
    if (found.size === 0) return [];
    const have = new Set<string>();
    for (const part of chunks([...found.keys()])) for (const r of await rowsOf(conn, "SELECT key_hash FROM contact_suppressions WHERE workspace_id = ? AND key_hash IN (?)", [to, part])) have.add(r.key_hash);
    return [...found.values()].filter((r) => !have.has(r.key_hash));
}
