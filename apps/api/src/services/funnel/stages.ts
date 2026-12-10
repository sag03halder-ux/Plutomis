/**
 * THE funnel stages and the ONE place their SQL lives. The funnel counts, the Outreach drill-down (lead-scope.ts builds its
 * `funnel` filter from here) and the tests all use these builders, so a bar and the list behind it cannot disagree.
 *
 * Unit and definitions (research/funnel-view.md section 2):
 *   - The unit is the LEAD. People counts (distinct person, a lead with no person counts as its own) sit next to it.
 *   - "reached(k)" = the lead has direct evidence for stage k OR for any LATER stage (closure). A lead that replied is
 *     counted as having been messaged, accepted, requested and viewed even when the row lacks those dates. The leads
 *     counted only through a later stage are reported as `implied`.
 *   - Direct evidence is a date column or, where no date exists, the lead's status. The status reading uses the Outreach
 *     ranking (LEAD_STATUS_PROGRESSION in shared-constants, replied promoted as in outreach-summary.ts): see
 *     STATUS_EVIDENCE. An ignored lead is read through ignored_previous_status, because "ignored" hides where it was.
 *   - Each reached lead then splits three ways, exactly once:
 *       moved_on  reached the next tracked stage (or any later one)
 *       ended     did not move on and its status is a dead end (DEAD_END_STATUSES)
 *       waiting   everything else
 *     For the last tracked stage nothing later is tracked yet, so moved_on is unknown (null), never 0.
 *   - Ignored leads are the user telling the campaign to skip a lead. They stay counted in the stages they reached (and in
 *     "ended"), but are left out of the DENOMINATOR of a conversion for the stages they never reached.
 *   - `quality`: a stage is "exact" when every lead counted for it has the stage's own recorded date, otherwise
 *     "inferred" (counted through its status, through a later stage, or through a fallback date such as response_date for
 *     Replied, which is only the last reply). Time-between-stage figures will use exact events only (a later phase).
 *
 * The bot and booking stages (qualified, meeting booked, meeting held, deal won; phase F3) read `lead_stage_events`. They
 * are TRACKED only in a workspace where their source exists (availability.ts: `ext` below is that list). Otherwise they are
 * listed with tracked: false and shown as "Not tracked yet", never as zero. Their reach is NOT implied by the stages before
 * them, and they imply earlier stages only where that is true: qualified implies replied, a booking made by the bot implies
 * replied (the bot only books after a reply), a held meeting implies a booked one. They are not a strict chain (a lead can
 * book without being marked qualified), so each has a PARENT stage that its step conversion is measured against.
 *
 * Everything here is fixed text: nothing from a request is ever interpolated into SQL (periods and ids are bound params).
 */
import { LEAD_STATUS_PROGRESSION } from "@plutomis/shared-constants";
import { LEAD_IGNORED } from "../../lib/lead-ignore.js";
import { badRequest } from "../crm/common.js";

export type StageKey = "added" | "profile_viewed" | "request_sent" | "accepted" | "first_message" | "replied";
export type UntrackedKey = "qualified" | "meeting_booked" | "meeting_held" | "deal_won";
/** The stages that come from events (phase F3). A workspace has some, all or none of them tracked (availability.ts). */
export type ExtKey = UntrackedKey;
export type AnyStageKey = StageKey | ExtKey;
export type Ext = readonly ExtKey[];

/** The stages that can be measured from lead rows today, in funnel order. */
export const TRACKED_STAGES: Array<{ key: StageKey; label: string; hint: string }> = [
    { key: "added", label: "Lead imported", hint: "Every lead in the selection" },
    { key: "profile_viewed", label: "Profile viewed", hint: "We opened the profile, or the lead got any later step" },
    { key: "request_sent", label: "Request sent", hint: "A connection request was sent, or the lead got any later step" },
    { key: "accepted", label: "Accepted", hint: "Connected: the request was accepted, or they were already connected" },
    { key: "first_message", label: "First message", hint: "A follow-up, InMail or email went out, or the lead replied" },
    { key: "replied", label: "Replied", hint: "The lead answered. Older replies are marked inferred" },
];

/**
 * The bot and booking stages: label, what proves them, the stage their conversion is measured against, and what to say
 * while a workspace has no source for them yet.
 */
export const EXT_STAGES: Array<{ key: ExtKey; label: string; hint: string; parent: AnyStageKey; reason: string }> = [
    { key: "qualified", label: "Qualified", hint: "A reply was marked qualified, by the AI bot or by a person", parent: "replied", reason: "No reply is marked qualified yet. Open a lead that replied (in People, Outreach view, or the review queue) and choose Mark as qualified, or turn on the AI bot to qualify replies" },
    { key: "meeting_booked", label: "Meeting booked", hint: "A meeting with the lead was booked", parent: "replied", reason: "Create a meeting type in Calendar to start tracking meetings" },
    { key: "meeting_held", label: "Meeting held", hint: "The meeting took place, as recorded in its outcome", parent: "meeting_booked", reason: "Create a meeting type in Calendar to start tracking meetings" },
    { key: "deal_won", label: "Deal won", hint: "A won CRM deal of this person, counted on one of their leads", parent: "replied", reason: "Create a deal in the CRM to start tracking won deals" },
];
/** Stages with no source yet, as the funnel lists them when a workspace has none of the bot or booking sources (kept for the F1 shape). */
export const UNTRACKED_STAGES: Array<{ key: UntrackedKey; label: string; reason: string }> = EXT_STAGES.map((e) => ({ key: e.key, label: e.label, reason: e.reason }));
export const EXT_ORDER: ExtKey[] = EXT_STAGES.map((e) => e.key);
/** Meetings booked and held are tracked together (a held meeting is a booked one). Order is the funnel order. */
export function normalizeExt(ext: Ext): ExtKey[] {
    return EXT_ORDER.filter((k) => ext.includes(k === "meeting_held" ? "meeting_booked" : k));
}
export const allStageKeys = (ext: Ext): AnyStageKey[] => [...STAGE_KEYS, ...normalizeExt(ext)];
export const isBaseStage = (k: string): k is StageKey => (STAGE_KEYS as string[]).includes(k);
export const parentOf = (k: ExtKey): AnyStageKey => EXT_STAGES.find((e) => e.key === k)!.parent;

export const STAGE_KEYS: StageKey[] = TRACKED_STAGES.map((s) => s.key);
export const UNTRACKED_KEYS: string[] = UNTRACKED_STAGES.map((s) => s.key);
export const FUNNEL_STATES = ["reached", "moved_on", "waiting", "ended"] as const;
export type FunnelState = (typeof FUNNEL_STATES)[number];
export const FUNNEL_ANCHORS = ["contacted_in_period", "added_in_period"] as const;
export type FunnelAnchor = (typeof FUNNEL_ANCHORS)[number];

/** Statuses that end a lead's path when it has not moved on. `completed` = the sequence finished with nothing more to send. */
export const DEAD_END_STATUSES = ["declined", "failed", "bounced", "withdrawn", "cancelled", "unavailable", "archived", "completed", LEAD_IGNORED] as const;

/**
 * What a bare status proves, read from the Outreach ranking (LEAD_STATUS_PROGRESSION; replied is promoted above all, as in
 * outreach-summary.ts). Transitional statuses (sending_*) prove only what came before them. `completed` and the dead ends
 * prove nothing on their own: the date columns decide. profile_viewed is an ad-hoc status outside the ranking.
 */
export function statusEvidence(status: string): StageKey | null {
    if (status === "profile_viewed") return "profile_viewed";
    if (status === "replied") return "replied";
    const rank = LEAD_STATUS_PROGRESSION[status];
    if (rank === undefined || status === "completed") return null;
    if (rank >= LEAD_STATUS_PROGRESSION.messaged!) return "first_message"; // messaged
    if (rank >= LEAD_STATUS_PROGRESSION.accepted!) return "accepted"; // accepted, sending_message
    if (rank >= LEAD_STATUS_PROGRESSION.connection_sent!) return "request_sent"; // connection_sent
    return null;
}
/** Statuses that prove each stage directly. Built once from the ranking, fixed text. */
export const STATUS_EVIDENCE: Record<StageKey, string[]> = (() => {
    const out: Record<StageKey, string[]> = { added: [], profile_viewed: [], request_sent: [], accepted: [], first_message: [], replied: [] };
    for (const status of [...Object.keys(LEAD_STATUS_PROGRESSION), "profile_viewed", "replied"]) {
        const stage = statusEvidence(status);
        if (stage && !out[stage].includes(status)) out[stage].push(status);
    }
    return out;
})();

const lit = (list: readonly string[]) => list.map((s) => `'${s.replace(/[^a-z_]/g, "")}'`).join(",");

/** The lead's status with ignored leads read as what they were before. */
export const effectiveStatusSql = (a = "l") =>
    `(CASE WHEN ${a}.status = '${LEAD_IGNORED}' THEN COALESCE(${a}.ignored_previous_status, 'pending') ELSE COALESCE(${a}.status, 'pending') END)`;

const hasIndexes = (col: string) => `(${col} IS NOT NULL AND ${col} REGEXP '[0-9]')`;

/** Direct evidence for a stage on a lead alias: its date column(s) or its status. */
export function directSql(stage: StageKey, a = "l"): string {
    const c = (col: string) => `${a}.${col}`;
    const byStatus = STATUS_EVIDENCE[stage].length ? `${effectiveStatusSql(a)} IN (${lit(STATUS_EVIDENCE[stage])})` : "0";
    switch (stage) {
        case "added":
            return "1";
        case "profile_viewed":
            return `(${c("profile_viewed_date")} IS NOT NULL OR ${byStatus})`;
        case "request_sent":
            return `(${c("sent_date")} IS NOT NULL OR ${byStatus})`;
        case "accepted":
            return `(${c("accepted_date")} IS NOT NULL OR ${byStatus})`;
        case "first_message":
            return `(${c("first_message_date")} IS NOT NULL OR ${c("inmail_sent_date")} IS NOT NULL OR ${hasIndexes(c("sent_follow_up_indexes"))} OR ${hasIndexes(c("email_follow_up_indexes"))} OR ${byStatus})`;
        case "replied":
            return `(${c("first_response_date")} IS NOT NULL OR ${c("response_date")} IS NOT NULL OR COALESCE(${c("reply_count")}, 0) > 0 OR COALESCE(${c("email_reply_count")}, 0) > 0 OR ${byStatus})`;
    }
}

/** The stage's OWN recorded, exact date is present (what makes a stage's quality "exact"). Replied needs first_response_date. */
export function recordedSql(stage: StageKey, a = "l"): string {
    const c = (col: string) => `${a}.${col}`;
    switch (stage) {
        case "added":
            return `${c("created_at")} IS NOT NULL`;
        case "profile_viewed":
            return `${c("profile_viewed_date")} IS NOT NULL`;
        case "request_sent":
            return `${c("sent_date")} IS NOT NULL`;
        case "accepted":
            return `${c("accepted_date")} IS NOT NULL`;
        case "first_message":
            return `(${c("first_message_date")} IS NOT NULL OR ${c("inmail_sent_date")} IS NOT NULL)`;
        case "replied":
            return `${c("first_response_date")} IS NOT NULL`;
    }
}

// ---------------------------------------------------------------------------------------------- bot and booking stages (events)

/** The flag (column of the per-lead derived table, and name of its SQL expression) of each event stage. `db` = booked by the bot. */
const EXT_FLAG: Record<ExtKey, string> = { qualified: "d6", meeting_booked: "d7", meeting_held: "d8", deal_won: "d9" };
const BOT_BOOKED_FLAG = "db";

/** Does the lead have an event for the stage (a probe on lse_lead_stage_idx). `extra` narrows it (always fixed text). */
const eventExists = (a: string, stage: string, extra = "") =>
    `EXISTS (SELECT 1 FROM lead_stage_events x WHERE x.workspace_id = ${a}.workspace_id AND x.lead_id = ${a}.id AND x.stage = '${stage}'${extra})`;

/** Direct evidence of an event stage on a lead alias. A held meeting is a booked one; a deal counts only while it is still won. */
export function extDirectSql(stage: ExtKey, a = "l"): string {
    switch (stage) {
        case "qualified":
            return eventExists(a, "qualified");
        case "meeting_booked":
            return `(${eventExists(a, "meeting_booked")} OR ${eventExists(a, "meeting_held")})`;
        case "meeting_held":
            return eventExists(a, "meeting_held");
        case "deal_won":
            return `EXISTS (SELECT 1 FROM lead_stage_events x JOIN deals dl ON dl.workspace_id = x.workspace_id AND dl.id = x.step_ref AND dl.status = 'won' WHERE x.workspace_id = ${a}.workspace_id AND x.lead_id = ${a}.id AND x.stage = 'deal_won')`;
    }
}
/** The lead has a meeting booked by the bot: the bot only books after a reply, so this implies Replied. */
export const botBookedSql = (a = "l") => eventExists(a, "meeting_booked", " AND x.step_ref = 'bot'");

/** The SQL expression behind a flag name (d1..d5 lead evidence, d6..d9 events, db bot booking). */
function flagExpr(name: string, a: string): string {
    if (name === BOT_BOOKED_FLAG) return botBookedSql(a);
    const ext = (Object.keys(EXT_FLAG) as ExtKey[]).find((k) => EXT_FLAG[k] === name);
    if (ext) return extDirectSql(ext, a);
    return directSql(STAGE_KEYS[Number(name.slice(1))]!, a);
}

/** Never reached for a stage this workspace does not track: say so instead of counting zero. */
const notTracked = (stage: string) => badRequest(`${stage.replace(/_/g, " ")} is not tracked yet`);

/** The flag column that is the stage's OWN direct evidence (null for `added`: every lead). */
export function ownFlagName(stage: AnyStageKey): string | null {
    if (isBaseStage(stage)) {
        const i = STAGE_KEYS.indexOf(stage);
        return i === 0 ? null : `d${i}`;
    }
    return EXT_FLAG[stage];
}

/**
 * The flags OR-ed together to say "reached(stage)" (empty for `added`: everyone). Lead stages: direct evidence for the stage or any
 * later lead stage (closure), and, where tracked, a qualified lead or a bot booking (both imply Replied). Event stages: their own
 * flag only (a held meeting is inside the booked flag).
 */
export function reachedFlagNames(stage: AnyStageKey, ext: Ext = []): string[] {
    const tracked = normalizeExt(ext);
    if (isBaseStage(stage)) {
        const from = STAGE_KEYS.indexOf(stage);
        if (from <= 0) return [];
        const names = STAGE_KEYS.slice(from).map((_, j) => `d${from + j}`);
        if (tracked.includes("qualified")) names.push(EXT_FLAG.qualified);
        if (tracked.includes("meeting_booked")) names.push(BOT_BOOKED_FLAG);
        return names;
    }
    if (!tracked.includes(stage)) throw notTracked(stage);
    return [EXT_FLAG[stage]];
}

/** The flags that mean "moved on from this stage", or null when no stage after it is tracked (moved_on is unknown, not zero). */
export function movedOnFlagNames(stage: AnyStageKey, ext: Ext = []): string[] | null {
    const tracked = normalizeExt(ext);
    let names: string[];
    if (isBaseStage(stage)) {
        const i = STAGE_KEYS.indexOf(stage);
        // before Replied the next lead stage; for Replied every tracked event stage (a lead can book without being qualified)
        names = i < STAGE_KEYS.length - 1 ? reachedFlagNames(STAGE_KEYS[i + 1]!, ext) : tracked.map((k) => EXT_FLAG[k]);
    } else {
        const after: Record<ExtKey, ExtKey[]> = {
            qualified: ["meeting_booked", "meeting_held", "deal_won"],
            meeting_booked: ["meeting_held", "deal_won"],
            meeting_held: ["deal_won"],
            deal_won: [],
        };
        names = after[stage].filter((k) => tracked.includes(k)).map((k) => EXT_FLAG[k]);
    }
    return names.length ? names : null;
}

const orJoin = (parts: string[]) => (parts.length ? `(${parts.join(" OR ")})` : "1");

/** reached(k): direct evidence for k or any later tracked stage (see reachedFlagNames). */
export function reachedSql(stage: AnyStageKey, a = "l", ext: Ext = []): string {
    return orJoin(reachedFlagNames(stage, ext).map((n) => flagExpr(n, a)));
}

export const isDeadEndSql = (a = "l") => `COALESCE(${a}.status, 'pending') IN (${lit(DEAD_END_STATUSES)})`;
export const isIgnoredSql = (a = "l") => `${a}.status = '${LEAD_IGNORED}'`;

/** moved_on(k): reached a later stage. Null when no later stage is tracked (unknown, see stateSql). */
export function movedOnSql(stage: AnyStageKey, a = "l", ext: Ext = []): string | null {
    const names = movedOnFlagNames(stage, ext);
    return names ? orJoin(names.map((n) => flagExpr(n, a))) : null;
}

/**
 * A stage and a state as a lead condition (the drill-down and the counts use exactly this).
 *   reached   reachedSql
 *   moved_on  reached AND moved on (400 when nothing after the stage is tracked)
 *   ended     reached AND NOT moved on AND dead end
 *   waiting   reached AND NOT moved on AND NOT dead end
 */
export function stateSql(stage: AnyStageKey, state: FunnelState, a = "l", ext: Ext = []): string {
    const reached = reachedSql(stage, a, ext);
    if (state === "reached") return reached;
    const moved = movedOnSql(stage, a, ext);
    if (state === "moved_on") {
        if (!moved) throw badRequest(`Nothing after ${stage.replace(/_/g, " ")} is tracked yet, so "moved on" is not available`);
        return `(${reached} AND ${moved})`;
    }
    const notMoved = moved ? `NOT ${moved}` : "1";
    return state === "ended" ? `(${reached} AND ${notMoved} AND ${isDeadEndSql(a)})` : `(${reached} AND ${notMoved} AND NOT ${isDeadEndSql(a)})`;
}

/**
 * The cohort anchor as an SQL expression (a datetime or NULL).
 *   contacted_in_period  the first outreach: connection request or InMail sent. Leads sent before PR #23 have no sent_date,
 *                        so they have no contact date and are in no period (the funnel reports them as `undated`).
 *   added_in_period      created_at, else assigned_at
 */
export function anchorSql(anchor: FunnelAnchor, a = "l"): string {
    const c = (col: string) => `${a}.${col}`;
    if (anchor === "added_in_period") return `COALESCE(${c("created_at")}, ${c("assigned_at")})`;
    return `LEAST(COALESCE(${c("sent_date")}, ${c("inmail_sent_date")}), COALESCE(${c("inmail_sent_date")}, ${c("sent_date")}))`;
}

/**
 * The same definitions as per-row FLAGS, for the funnel counts: the direct evidence, the recorded date and the dead end
 * of a lead are evaluated ONCE per row in a derived table (columns d1..d5, c0..c5, dead, ign built from directSql,
 * recordedSql, isDeadEndSql and isIgnoredSql above; d6..d9 and db for the tracked event stages), and the aggregates combine
 * the flags (reachedFlag, stateFlag). The combinations mirror reachedSql and stateSql; the tests compare both against each
 * other and an independent oracle. Evaluating a stage's date columns and the status CASE once instead of once per aggregate
 * is what keeps the funnel fast.
 */
export function flagColumnsSql(a = "l", only: "all" | "direct" = "all", ext: Ext = []): string {
    const cols: string[] = [];
    if (only === "direct") cols.push(...STAGE_KEYS.slice(1).map((s, i) => `(${directSql(s, a)}) AS d${i + 1}`));
    else {
        STAGE_KEYS.forEach((s, i) => {
            if (i > 0) cols.push(`(${directSql(s, a)}) AS d${i}`);
            cols.push(`(${recordedSql(s, a)}) AS c${i}`);
        });
        cols.push(`(${isDeadEndSql(a)}) AS dead`, `(${isIgnoredSql(a)}) AS ign`);
    }
    const tracked = normalizeExt(ext);
    for (const k of tracked) cols.push(`(${extDirectSql(k, a)}) AS ${EXT_FLAG[k]}`);
    if (tracked.includes("meeting_booked")) cols.push(`(${botBookedSql(a)}) AS ${BOT_BOOKED_FLAG}`);
    return cols.join(", ");
}
/** reached(k) over the flag columns of alias t. */
export function reachedFlag(stage: AnyStageKey, t = "t", ext: Ext = []): string {
    return orJoin(reachedFlagNames(stage, ext).map((n) => `${t}.${n}`));
}
/** The moved-on condition over the flag columns, or null when nothing after the stage is tracked. */
export function movedOnFlag(stage: AnyStageKey, t = "t", ext: Ext = []): string | null {
    const names = movedOnFlagNames(stage, ext);
    return names ? orJoin(names.map((n) => `${t}.${n}`)) : null;
}
/** stateSql over the flag columns. */
export function stateFlag(stage: AnyStageKey, state: FunnelState, t = "t", ext: Ext = []): string {
    const reached = reachedFlag(stage, t, ext);
    if (state === "reached") return reached;
    const moved = movedOnFlag(stage, t, ext);
    if (state === "moved_on") {
        if (!moved) throw badRequest(`Nothing after ${stage.replace(/_/g, " ")} is tracked yet, so "moved on" is not available`);
        return `(${reached} AND ${moved})`;
    }
    const notMoved = moved ? `NOT ${moved}` : "1";
    return state === "ended" ? `(${reached} AND ${notMoved} AND ${t}.dead)` : `(${reached} AND ${notMoved} AND NOT ${t}.dead)`;
}

export type FunnelFilter = { stage?: string; state?: string; anchor?: string; from?: Date; to?: Date };

/** Validates a stage key from a request (tracked ones only) and says plainly when it is not tracked yet. */
export function parseStage(value: string, ext: Ext = []): AnyStageKey {
    if ((STAGE_KEYS as string[]).includes(value)) return value as StageKey;
    if (normalizeExt(ext).includes(value as ExtKey)) return value as ExtKey;
    if (UNTRACKED_KEYS.includes(value)) throw badRequest(`${value.replace(/_/g, " ")} is not tracked yet`);
    throw badRequest("Unknown funnel stage");
}

/**
 * The conditions of a funnel filter on a lead alias: the cohort (anchor inside [from, to)) and/or the stage and state.
 * `from` and `to` are UTC instants computed from the viewer's dates (period.ts). Values are bound params.
 */
export function funnelConditions(f: FunnelFilter, a = "l", ext: Ext = []): { conditions: string[]; params: (string | number | Date)[] } {
    const conditions: string[] = [];
    const params: (string | number | Date)[] = [];
    if (f.from || f.to) {
        const anchor = f.anchor ?? "contacted_in_period";
        if (!(FUNNEL_ANCHORS as readonly string[]).includes(anchor)) throw badRequest("anchor must be contacted_in_period or added_in_period");
        const expr = anchorSql(anchor as FunnelAnchor, a);
        if (f.from) { conditions.push(`${expr} >= ?`); params.push(f.from); }
        if (f.to) { conditions.push(`${expr} < ?`); params.push(f.to); }
    }
    if (f.stage) {
        const state = f.state ?? "reached";
        if (!(FUNNEL_STATES as readonly string[]).includes(state)) throw badRequest("state must be reached, moved_on, waiting or ended");
        conditions.push(stateSql(parseStage(f.stage, ext), state as FunnelState, a, ext));
    }
    return { conditions, params };
}
