/**
 * Derives `lead_stage_events` from what already exists, and heals what the live hooks missed. Two entry points share one
 * set of statements:
 *
 *   runFunnelReconcile   the cron (cron:funnel-reconcile, every 10 minutes): the leads that changed since the cursor, a rotating
 *                        sweep over ALL leads (so a missed write is found within one rotation), then the booking, deal and
 *                        bot tables. Resumable: the cursors live in search_watermark (names funnel_*).
 *   backfillWorkspace    the same derivation for one workspace by lead id, with a cursor the caller passes back, so an admin
 *                        can run it to completion in steps. Re-runnable: a finished backfill changes nothing when repeated.
 *
 * NEVER INVENTS A DATE. An event is written only from a column that holds the time, with the quality that column deserves:
 *   added           created_at                                   exact
 *   profile_viewed  profile_viewed_date                          exact; bound when it is not before accepted_date (older rows
 *                                                                kept the post-connection re-view, so it may be a later view)
 *   request_sent    sent_date                                    exact (leads sent before dates were recorded stay without)
 *   accepted        accepted_date                                exact
 *   first_message   first_message_date / inmail_sent_date        exact; bound = last_follow_up_date when no first date exists
 *   replied         first_response_date                          exact; bound = response_date (the LAST reply) for older rows
 *   meeting_*       bookings (confirmed_at, outcome_at, cancelled_at)   exact
 *   deal_won        deals.closed_at, attributed to the person's lead   exact
 *   qualified       the bot's qualified_book / qualified_handoff events, or a person's mark   exact
 * `source` is backfill for history, drift when the event of a hooked stage happened after the hooks went live and no hook
 * wrote it (the number the health report shows), derived for the table based stages. Everything is INSERT IGNORE on the
 * idempotency key, so replays and races write nothing twice, and nothing here updates or deletes a row.
 */
import { execute, query } from "@plutomis/db";
import { LEAD_IGNORED } from "../../lib/lead-ignore.js";
import { EVENT_COLUMNS, campaignSnapshotSql, dealKey, recordLeadStage, type EventStage } from "./stage-events.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void } | null | undefined;
export type Inserted = Record<string, number>;

// MariaDB turns an IN list of 1000 or more values into a materialized subquery (about 15 times slower), so stay below that
const ID_CHUNK = 500;
const hasIdx = (col: string) => `(l.${col} IS NOT NULL AND l.${col} REGEXP '[0-9]')`;

type Derivation = {
    stage: EventStage;
    occurred: string;
    quality: string;
    where: string;
    /** Hooked stages split into backfill (before the hooks went live) and drift (after). */
    hooked: boolean;
};

const BOUND_PROFILE_VIEW = `IF(l.accepted_date IS NOT NULL AND l.profile_viewed_date >= l.accepted_date, 'bound', 'exact')`;
const FIRST_MESSAGE_AT = `LEAST(COALESCE(l.first_message_date, l.inmail_sent_date), COALESCE(l.inmail_sent_date, l.first_message_date))`;

export const LEAD_DERIVATIONS: Derivation[] = [
    { stage: "added", occurred: "l.created_at", quality: "'exact'", where: "l.created_at IS NOT NULL", hooked: false },
    { stage: "profile_viewed", occurred: "l.profile_viewed_date", quality: BOUND_PROFILE_VIEW, where: "l.profile_viewed_date IS NOT NULL", hooked: true },
    { stage: "request_sent", occurred: "l.sent_date", quality: "'exact'", where: "l.sent_date IS NOT NULL", hooked: true },
    { stage: "accepted", occurred: "l.accepted_date", quality: "'exact'", where: "l.accepted_date IS NOT NULL", hooked: true },
    { stage: "first_message", occurred: FIRST_MESSAGE_AT, quality: "'exact'", where: "(l.first_message_date IS NOT NULL OR l.inmail_sent_date IS NOT NULL)", hooked: true },
    {
        stage: "first_message",
        occurred: "l.last_follow_up_date",
        quality: "'bound'",
        where: `(l.first_message_date IS NULL AND l.inmail_sent_date IS NULL AND l.last_follow_up_date IS NOT NULL AND (${hasIdx("sent_follow_up_indexes")} OR ${hasIdx("email_follow_up_indexes")}))`,
        hooked: false,
    },
    // replies are derived from first_response_date (the chat webhook writes it once); no hook in the webhook files
    { stage: "replied", occurred: "l.first_response_date", quality: "'exact'", where: "l.first_response_date IS NOT NULL", hooked: false },
    {
        stage: "replied",
        occurred: "l.response_date",
        quality: "'bound'",
        where: `(l.first_response_date IS NULL AND l.response_date IS NOT NULL AND (l.status = 'replied' OR (l.status = '${LEAD_IGNORED}' AND l.ignored_previous_status = 'replied') OR COALESCE(l.reply_count, 0) > 0 OR COALESCE(l.email_reply_count, 0) > 0))`,
        hooked: false,
    },
];

/** One INSERT ... SELECT of a derivation for a list of lead ids. `recent` splits hooked stages into drift (true) and backfill (false). */
type Target = { kind: "ids"; count: number } | { kind: "range"; workspace: boolean };

export function leadInsertSql(d: Derivation, target: Target, recent: boolean | null): string {
    const pick = target.kind === "ids" ? `l.id IN (${Array(target.count).fill("?").join(",")})` : `l.id >= ? AND l.id <= ?${target.workspace ? " AND l.workspace_id = ?" : ""}`;
    const source = d.hooked ? (recent ? "'drift'" : "'backfill'") : "'backfill'";
    const split = d.hooked ? ` AND ${d.occurred} ${recent ? ">=" : "<"} ?` : "";
    return `INSERT IGNORE INTO lead_stage_events (${EVENT_COLUMNS})
     SELECT l.workspace_id, l.id, l.person_id, ${campaignSnapshotSql("l")}, l.lead_sheet_id, l.assigned_account_id,
            '${d.stage}', ${d.occurred}, ${d.quality}, 'system', NULL, NULL, NULL, ${source}, CONCAT('m:', l.id, ':${d.stage}:', ${d.quality})
       FROM leads l
      WHERE ${pick} AND l.workspace_id IS NOT NULL AND l.workspace_id <> '' AND ${d.where}${split}
        AND NOT EXISTS (SELECT 1 FROM lead_stage_events x WHERE x.workspace_id = l.workspace_id AND x.idempotency_key = CONCAT('m:', l.id, ':${d.stage}:', ${d.quality}))`;
}

/** Runs every derivation for one target (a short id list, or an id range with an optional workspace) and counts what each added. */
async function runDerivations(target: Target, targetParams: (string | number)[], hooksSince: Date, inserted: Inserted): Promise<void> {
    for (const d of LEAD_DERIVATIONS) {
        for (const recent of d.hooked ? [false, true] : [null]) {
            const res: any = await execute(leadInsertSql(d, target, recent), d.hooked ? [...targetParams, hooksSince] : targetParams);
            const n = Number(res?.affectedRows ?? 0);
            if (n > 0) {
                const key = d.hooked && recent ? `${d.stage}:drift` : d.stage;
                inserted[key] = (inserted[key] ?? 0) + n;
            }
        }
    }
}

/** The derivations for a set of leads (any workspace). Returns how many rows each stage and source added. */
export async function reconcileLeadIds(ids: string[], hooksSince: Date, inserted: Inserted = {}): Promise<Inserted> {
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        await runDerivations({ kind: "ids", count: chunk.length }, chunk, hooksSince, inserted);
    }
    return inserted;
}

/** The same for every lead whose id is in [lo, hi] (a primary key range scan), optionally only one workspace's. */
export async function reconcileLeadRange(lo: string, hi: string, hooksSince: Date, inserted: Inserted = {}, workspaceId?: string): Promise<Inserted> {
    await runDerivations({ kind: "range", workspace: !!workspaceId }, workspaceId ? [lo, hi, workspaceId] : [lo, hi], hooksSince, inserted);
    return inserted;
}

// ---------------------------------------------------------------------------------------------- bookings, deals, bot

const wsFilter = (col: string, workspaceId?: string) => (workspaceId ? ` AND ${col} = ?` : "");
const exists = (key: string) => `NOT EXISTS (SELECT 1 FROM lead_stage_events x WHERE x.workspace_id = b.workspace_id AND x.idempotency_key = ${key})`;

type BookingDerivation = { stage: EventStage; kind: string; occurred: string; where: string; actor: string };
const BOOKED_STATUSES = "'confirmed','rescheduled','completed','no_show','needs_attention'";
const BOOKING_DERIVATIONS: BookingDerivation[] = [
    { stage: "meeting_booked", kind: "booked", occurred: "COALESCE(b.confirmed_at, b.created_at)", where: `(b.confirmed_at IS NOT NULL OR b.status IN (${BOOKED_STATUSES}))`, actor: "IF(b.source = 'bot', 'bot', IF(b.created_by_type = 'contact', 'contact', 'human'))" },
    { stage: "meeting_held", kind: "held", occurred: "b.outcome_at", where: "(b.outcome = 'held' AND b.outcome_at IS NOT NULL)", actor: "'human'" },
    { stage: "meeting_no_show", kind: "no_show", occurred: "b.outcome_at", where: "(b.outcome = 'no_show' AND b.outcome_at IS NOT NULL)", actor: "'human'" },
    { stage: "meeting_canceled", kind: "canceled", occurred: "b.cancelled_at", where: "(b.status = 'cancelled' AND b.cancelled_at IS NOT NULL)", actor: "IF(b.cancelled_by = 'attendee', 'contact', 'human')" },
];

/** Meeting events from the booking table (confirmed, held, no-show, canceled), for the leads they are linked to. */
export async function deriveBookingEvents(workspaceId?: string, inserted: Inserted = {}): Promise<Inserted> {
    for (const d of BOOKING_DERIVATIONS) {
        const key = `CONCAT('booking:', b.id, ':${d.kind}')`;
        try {
            const res: any = await execute(
                `INSERT IGNORE INTO lead_stage_events (${EVENT_COLUMNS})
                 SELECT b.workspace_id, l.id, l.person_id, ${campaignSnapshotSql("l")}, l.lead_sheet_id, l.assigned_account_id,
                        '${d.stage}', ${d.occurred}, 'exact', ${d.actor}, NULL, b.source, NULL, 'derived', ${key}
                   FROM bookings b JOIN leads l ON l.id = b.lead_id AND l.workspace_id = b.workspace_id
                  WHERE b.lead_id IS NOT NULL AND ${d.where}${wsFilter("b.workspace_id", workspaceId)} AND ${exists(key)}`,
                workspaceId ? [workspaceId] : [],
            );
            const n = Number(res?.affectedRows ?? 0);
            if (n > 0) inserted[d.stage] = (inserted[d.stage] ?? 0) + n;
        } catch (err: any) {
            if (!/doesn't exist/i.test(String(err?.message))) throw err; // no booking tables yet: nothing to derive
        }
    }
    return inserted;
}

export const DEAL_BATCH = 500;
/**
 * A won deal becomes a `deal_won` event on one lead of its person (deals carry person_id only). The rule (research 2.5): the
 * person's lead with the most recent reply before the deal was closed; if none replied, the lead with the latest booked
 * meeting; if none, the person's earliest lead. A person with no lead is not attributed. The deal stays counted only while it is won
 * (the funnel joins the event to the deal), so a reopened deal drops out without deleting anything.
 */
export async function deriveDealEvents(workspaceId?: string, inserted: Inserted = {}): Promise<Inserted> {
    let deals: any[];
    try {
        deals = (await query(
            `SELECT d.id, d.workspace_id, d.person_id, d.closed_at, d.value, d.currency, d.created_by,
                    TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', d.closed_at) DIV 1000 AS closed_ms
               FROM deals d
              WHERE d.status = 'won' AND d.closed_at IS NOT NULL AND d.person_id IS NOT NULL${wsFilter("d.workspace_id", workspaceId)}
                AND EXISTS (SELECT 1 FROM leads l WHERE l.workspace_id = d.workspace_id AND l.person_id = d.person_id)
                AND NOT EXISTS (SELECT 1 FROM lead_stage_events x WHERE x.workspace_id = d.workspace_id
                                   AND x.idempotency_key = CONCAT('deal:', d.id, ':won:', TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', d.closed_at) DIV 1000))
              LIMIT ${DEAL_BATCH}`,
            workspaceId ? [workspaceId] : [],
        )) as any[];
    } catch (err: any) {
        if (/doesn't exist/i.test(String(err?.message))) return inserted;
        throw err;
    }
    for (const d of deals) {
        const leads = (await query(`SELECT id FROM leads WHERE workspace_id = ? AND person_id = ? ORDER BY created_at, id LIMIT 200`, [d.workspace_id, d.person_id])) as { id: string }[];
        if (leads.length === 0) continue;
        const ids = leads.map((l) => l.id);
        const mark = ids.map(() => "?").join(",");
        const latest = async (stage: string) =>
            ((await query(
                `SELECT lead_id FROM lead_stage_events WHERE workspace_id = ? AND stage = ? AND occurred_at <= ? AND lead_id IN (${mark}) ORDER BY occurred_at DESC, id DESC LIMIT 1`,
                [d.workspace_id, stage, d.closed_at, ...ids],
            )) as { lead_id: string }[])[0]?.lead_id;
        let rule = "replied";
        let leadId = await latest("replied");
        if (!leadId) (rule = "booked", (leadId = await latest("meeting_booked")));
        if (!leadId) (rule = "earliest", (leadId = ids[0]));
        const wrote = await recordLeadStage({
            leadId: leadId!,
            stage: "deal_won",
            occurredAt: new Date(d.closed_at),
            quality: "exact",
            source: "derived",
            actorType: "human",
            actorId: d.created_by ?? null,
            stepRef: d.id,
            payload: { value: d.value === null ? null : Number(d.value), currency: d.currency, rule },
            // the key is the one the NOT EXISTS above builds, from the same column
            idempotencyKey: dealKey(d.id, Number(d.closed_ms)),
        });
        if (wrote) inserted.deal_won = (inserted.deal_won ?? 0) + 1;
    }
    return inserted;
}

/** The state machine events that mean "the bot judged this lead qualified": it moved to booking, or handed the qualified lead to a person. */
export const BOT_QUALIFIED_EVENTS = ["qualified_book", "qualified_handoff"] as const;

/**
 * `qualified` events from the bot's own log (bot_conversation_events, migration 49): the first time its state machine recorded a
 * qualified_book or qualified_handoff for the lead. A human mark and a bot mark share one key: the first writer wins. A workspace
 * without the bot tables simply has nothing to derive.
 */
export async function deriveBotQualified(workspaceId?: string, inserted: Inserted = {}): Promise<Inserted> {
    try {
        const res: any = await execute(
            `INSERT IGNORE INTO lead_stage_events (${EVENT_COLUMNS})
             SELECT e.workspace_id, l.id, l.person_id, ${campaignSnapshotSql("l")}, l.lead_sheet_id, l.assigned_account_id,
                    'qualified', e.first_at, 'exact', 'bot', NULL, 'bot', NULL, 'derived', CONCAT('m:', l.id, ':qualified:exact')
               FROM (SELECT workspace_id, lead_id, MIN(created_at) AS first_at FROM bot_conversation_events
                      WHERE event IN (${BOT_QUALIFIED_EVENTS.map((v) => `'${v}'`).join(",")})${wsFilter("workspace_id", workspaceId)} GROUP BY workspace_id, lead_id) e
               JOIN leads l ON l.id = e.lead_id AND l.workspace_id = e.workspace_id
              WHERE NOT EXISTS (SELECT 1 FROM lead_stage_events x WHERE x.workspace_id = e.workspace_id AND x.idempotency_key = CONCAT('m:', l.id, ':qualified:exact'))`,
            workspaceId ? [workspaceId] : [],
        );
        const n = Number(res?.affectedRows ?? 0);
        if (n > 0) inserted.qualified = (inserted.qualified ?? 0) + n;
    } catch (err: any) {
        if (!/doesn't exist/i.test(String(err?.message))) throw err; // the bot tables are not there yet
    }
    return inserted;
}

/** The three table based sources, in the order that lets deals see replies and bookings. */
export async function deriveTableEvents(workspaceId?: string, inserted: Inserted = {}): Promise<Inserted> {
    await deriveBookingEvents(workspaceId, inserted);
    await deriveBotQualified(workspaceId, inserted);
    await deriveDealEvents(workspaceId, inserted);
    return inserted;
}

// ---------------------------------------------------------------------------------------------- cursors and the cron

const EPOCH = "1970-01-02 00:00:00.000";
const FMT = "'%Y-%m-%d %H:%i:%s.%f'";
const UPDATED = "funnel_updated";
const SWEEP = "funnel_sweep";
const HOOKS_LIVE = "funnel_hooks_live";
export const UPDATED_BATCH = 500;
export const SWEEP_BATCH = 2000;
export const SAFETY_SECONDS = 30;
export const PASS_BUDGET_MS = 90_000;

async function readCursor(name: string): Promise<{ ts: string; id: string }> {
    const rows = (await query(`SELECT DATE_FORMAT(last_ts, ${FMT}) AS ts, last_id FROM search_watermark WHERE name = ?`, [name])) as any[];
    return { ts: String(rows[0]?.ts ?? EPOCH), id: String(rows[0]?.last_id ?? "") };
}
const writeCursor = (name: string, ts: string, id: string) => execute("UPDATE search_watermark SET last_ts = ?, last_id = ?, updated_at = NOW(3) WHERE name = ?", [ts, id, name]);

/** The moment the hooks went live: set once, by the first reconcile pass after the deploy. Events after it that no hook wrote are drift. */
export async function hooksLiveSince(): Promise<Date> {
    await execute("INSERT IGNORE INTO search_watermark (name, last_ts, last_id, last_ws) VALUES (?, NOW(3), '', '')", [HOOKS_LIVE]);
    const rows = (await query("SELECT last_ts FROM search_watermark WHERE name = ?", [HOOKS_LIVE])) as any[];
    return new Date(rows[0].last_ts);
}

export type ReconcileStats = { updated_scanned: number; sweep_scanned: number; sweep_wrapped: boolean; inserted: Inserted; drift: number; ms: number };

/**
 * One cron pass. Safe to run any number of times, concurrently or after a crash (every write is INSERT IGNORE). `target` can be
 * passed by tests; in production it is the database clock minus SAFETY_SECONDS, so a row whose transaction commits a little
 * after its timestamp is still inside a later window.
 */
export async function runFunnelReconcile(log?: Log, opts: { target?: string; budgetMs?: number; updatedBatch?: number; sweepBatch?: number } = {}): Promise<ReconcileStats> {
    const started = Date.now();
    const deadline = started + (opts.budgetMs ?? PASS_BUDGET_MS);
    const updatedBatch = opts.updatedBatch ?? UPDATED_BATCH;
    const sweepBatch = opts.sweepBatch ?? SWEEP_BATCH;
    const target = opts.target ?? String(((await query(`SELECT DATE_FORMAT(NOW(3) - INTERVAL ${SAFETY_SECONDS} SECOND, ${FMT}) AS t`)) as any[])[0]?.t);
    for (const name of [UPDATED, SWEEP]) await execute("INSERT IGNORE INTO search_watermark (name, last_ts, last_id, last_ws) VALUES (?, ?, '', '')", [name, EPOCH]);
    const since = await hooksLiveSince();
    const inserted: Inserted = {};
    let updatedScanned = 0;
    let sweepScanned = 0;
    let wrapped = false;

    // leads changed since the cursor
    for (let i = 0; i < 5 && Date.now() < deadline; i++) {
        const cur = await readCursor(UPDATED);
        const rows = (await query(
            `SELECT id, DATE_FORMAT(updated_at, ${FMT}) AS ts FROM leads WHERE updated_at >= ? AND updated_at <= ? AND (updated_at > ? OR id > ?) ORDER BY updated_at, id LIMIT ${updatedBatch}`,
            [cur.ts, target, cur.ts, cur.id],
        )) as { id: string; ts: string }[];
        if (rows.length > 0) {
            await reconcileLeadIds(rows.map((r) => r.id), since, inserted);
            updatedScanned += rows.length;
            const last = rows[rows.length - 1]!;
            await writeCursor(UPDATED, last.ts, last.id);
        }
        if (rows.length < updatedBatch) {
            const reached = rows.length > 0 && rows[rows.length - 1]!.ts > cur.ts ? rows[rows.length - 1]!.ts : cur.ts;
            if (reached < target) await writeCursor(UPDATED, target, "");
            break;
        }
    }

    // the rotating sweep over every lead by id: the safety net for rows whose updated_at never moved
    for (let i = 0; i < 5 && Date.now() < deadline; i++) {
        const cur = await readCursor(SWEEP);
        const rows = (await query(`SELECT id FROM leads WHERE id > ? ORDER BY id LIMIT ${sweepBatch}`, [cur.id])) as { id: string }[];
        if (rows.length > 0) await reconcileLeadRange(rows[0]!.id, rows[rows.length - 1]!.id, since, inserted);
        sweepScanned += rows.length;
        wrapped = rows.length < sweepBatch;
        await writeCursor(SWEEP, EPOCH, wrapped ? "" : rows[rows.length - 1]!.id);
        if (wrapped) break;
    }

    await deriveTableEvents(undefined, inserted);
    const drift = Object.entries(inserted).filter(([k]) => k.endsWith(":drift")).reduce((sum, [, v]) => sum + v, 0);
    const stats = { updated_scanned: updatedScanned, sweep_scanned: sweepScanned, sweep_wrapped: wrapped, inserted, drift, ms: Date.now() - started };
    log?.info?.(stats, "[FUNNEL] reconcile");
    if (drift > 0) log?.warn?.({ drift, inserted }, "[FUNNEL] hooks missed events that the reconcile job had to add");
    return stats;
}

// ---------------------------------------------------------------------------------------------- backfill of one workspace

export type BackfillResult = { cursor: string | null; done: boolean; scanned: number; inserted: Inserted };

/**
 * Derives the events of one workspace's leads in lead id order, `maxBatches` batches of `batch` leads per call. The cursor is
 * the last lead id handled: pass it back to continue. When the leads are done the booking, deal and bot sources of the
 * workspace are derived too. Re-runnable: running it again from the start only adds what is still missing.
 */
export async function backfillWorkspace(workspaceId: string, opts: { cursor?: string | null; batch?: number; maxBatches?: number } = {}): Promise<BackfillResult> {
    const batch = Math.min(Math.max(opts.batch ?? 1000, 1), 2000);
    const maxBatches = Math.min(Math.max(opts.maxBatches ?? 10, 1), 200);
    const since = await hooksLiveSince();
    const inserted: Inserted = {};
    let cursor = opts.cursor ?? "";
    let scanned = 0;
    let done = false;
    for (let i = 0; i < maxBatches; i++) {
        const rows = (await query(`SELECT id FROM leads WHERE workspace_id = ? AND id > ? ORDER BY id LIMIT ${batch}`, [workspaceId, cursor])) as { id: string }[];
        if (rows.length > 0) {
            await reconcileLeadRange(rows[0]!.id, rows[rows.length - 1]!.id, since, inserted, workspaceId);
            scanned += rows.length;
            cursor = rows[rows.length - 1]!.id;
        }
        if (rows.length < batch) {
            done = true;
            break;
        }
    }
    if (done) await deriveTableEvents(workspaceId, inserted);
    return { cursor: done ? null : cursor, done, scanned, inserted };
}
