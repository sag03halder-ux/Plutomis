/**
 * "Launch outreach for a segment" (migration 71): one Pluto plan template that chains the P3 plan steps, and the checklist of what is still needed before a
 * person presses Start. The plan only CREATES and EDITS drafts: it has no step that starts, sends, schedules or raises anything (the guard test runs over
 * every step kind). The person approves the whole plan once, or step by step, exactly like any other plan.
 *
 *   1  add_icp_segment            only when the segment is new (admins; a plan with this step needs an admin to approve it)
 *   2  create_lead_sheet          a Daily ICP leads sheet for the audience (hiring roles as the buying signal, the segment's titles and industries),
 *                                 confirmed by a person before it starts; or no step at all when the person named an existing list (lead_sheet_id).
 *                                 Pluto never makes a keyword search sheet (owner's rule, 2026-11-15).
 *   3  create_campaign_draft      from Message Library templates or a drafted sequence, status draft, the schedule inside the allowed ranges
 *   4  propose_bot_config         the reply bot DRAFT of that campaign (publishing stays with people)
 *   5  propose_booking_setup      a meeting type, saved inactive
 *   6  create_campaign_funnel       a private funnel for the campaign's numbers
 *   7  check_setup_against_sops   the Brain check's deterministic checks
 */
import { loadProfile, realDb } from "../business-profile/profile.service.js";
import { clip, ToolNotFound, ToolRefused } from "../agent/suite/kit.js";
import { CAMPAIGN_NAME_MAX } from "../../lib/campaign-config.js";
import { createPlan, type PlanCtx, type PlanDeps, type PlanInput, type PlanView, type StepInput } from "../copilot/plans.service.js";
import { parseJson, type Db } from "./common.js";
import { dailyLeadsEnabled } from "../../queues/cron-daily-leads.job.js";

export type LaunchSegment = { name: string; titles: string[]; industries: string[]; regions: string[]; exclusions: string[]; angle: string; summary: string; pains: string[] };

export type LaunchInput = {
    name: string;
    segment_id?: string;
    new_segment?: Record<string, unknown> & { name: string };
    audience?: { name: string; titles: string[]; industries?: string[]; regions?: string[]; exclusions?: string[] };
    linkedin_account_id: string;
    /** an existing lead list of the workspace to use as the audience (no list is created) */
    lead_sheet_id?: string;
    /** for a new Daily ICP leads list: 1 to 5 roles a company that needs the offer would be hiring for */
    job_keywords?: string[];
    target_count?: number;
    template_ids?: string[];
    connection_note?: string;
    follow_ups?: { message: string; delay_days: number; delay_hours?: number }[];
    schedule: { days: string[]; from: string; to: string; timezone: string };
    daily_limit?: number;
    reply_bot?: boolean;
    meeting_type?: { name: string; duration_min: number; location_kind?: "meet" | "phone" | "in_person" };
    save_funnel?: boolean;
    check_setup?: boolean;
};

/** What Pluto says when it cannot make the audience list itself. */
const NO_LIST = "Or give lead_sheet_id for an existing list. Pluto makes a new list only from a post link, a LinkedIn people search link, or the account's connections, incoming invitations or sent requests (create_lead_sheet), so ask the person which one first. A CSV, a classic search or a Sales Navigator list the person makes on the Lists page (/lists?new=true).";

const FOLLOW_DELAYS = [3, 5, 7, 10, 14];
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : []);

async function resolveSegment(db: Db, ws: string, a: LaunchInput): Promise<{ seg: LaunchSegment; existingId: string | null; isNew: boolean }> {
    if (a.segment_id) {
        const p = await loadProfile(db, ws);
        const s = p.segments.find((x) => x.id === a.segment_id);
        if (!s) throw new ToolNotFound("Segment");
        return { seg: { name: s.name, titles: s.titles, industries: s.industries, regions: s.regions, exclusions: s.exclusions, angle: s.angle ?? "", summary: s.summary ?? "", pains: s.pains }, existingId: s.id, isNew: false };
    }
    if (a.new_segment) {
        const n = a.new_segment as any;
        return { seg: { name: n.name, titles: arr(n.titles), industries: arr(n.industries), regions: arr(n.regions), exclusions: arr(n.exclusions), angle: String(n.angle ?? ""), summary: String(n.summary ?? ""), pains: arr(n.pains) }, existingId: null, isNew: true };
    }
    if (a.audience) {
        const x = a.audience;
        return { seg: { name: x.name, titles: arr(x.titles), industries: arr(x.industries), regions: arr(x.regions), exclusions: arr(x.exclusions), angle: "", summary: "", pains: [] }, existingId: null, isNew: false };
    }
    throw new ToolRefused("Pick the audience: an existing segment (segment_id), a new one (new_segment) or just its job titles (audience).", "invalid");
}

/** The wording: Message Library templates (their text, not copies) or a sequence the model drafted. A template of another kind is refused with the reason. */
async function resolveMessages(db: Db, ws: string, a: LaunchInput): Promise<{ connection_note?: string; follow_ups: { message: string; delay_days: number; delay_hours?: number }[]; from_library: string[] }> {
    if (a.template_ids?.length) {
        const ids = [...new Set(a.template_ids)];
        const rows = (await db.query(`SELECT id, name, type, message FROM message_templates WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [ws, ...ids])) as any[];
        const byId = new Map(rows.map((r) => [String(r.id), r]));
        let note: string | undefined;
        const follow: { message: string; delay_days: number }[] = [];
        for (const id of ids) {
            const t = byId.get(id);
            if (!t) throw new ToolNotFound("Template");
            if (t.type === "connection_request") {
                if (note !== undefined) throw new ToolRefused("Pick one connection request template.", "invalid");
                note = String(t.message);
            } else if (t.type === "follow_up") follow.push({ message: String(t.message), delay_days: FOLLOW_DELAYS[Math.min(follow.length, FOLLOW_DELAYS.length - 1)]! });
            else throw new ToolRefused(`The template "${clip(t.name, 60)}" is a ${String(t.type).replace(/_/g, " ")} template. A campaign uses a connection request and follow-up messages.`, "invalid");
        }
        return { connection_note: note, follow_ups: follow, from_library: ids };
    }
    if (!a.connection_note && !(a.follow_ups?.length)) throw new ToolRefused("Give the wording: template_ids from the Message Library, or a connection_note and follow_ups.", "invalid");
    return { connection_note: a.connection_note, follow_ups: a.follow_ups ?? [], from_library: [] };
}

export function keywordsFor(seg: LaunchSegment): { type: "include" | "exclude"; text: string }[] {
    const cut = (s: string) => clip(s, 80);
    const base = seg.titles.length ? seg.titles : seg.industries;
    const include = [...new Set(base.map(cut))].slice(0, 4).map((text) => ({ type: "include" as const, text }));
    if (include.length === 0) throw new ToolRefused("The audience needs at least one job title or industry to search for.", "invalid");
    const exclude = [...new Set(seg.exclusions.map(cut))].slice(0, 6 - include.length).slice(0, 2).map((text) => ({ type: "exclude" as const, text }));
    return [...include, ...exclude];
}

/** Builds the plan input (steps with arguments). createPlan then validates every step against its tool, previews it and stores the plan as a DRAFT. */
export async function buildLaunchPlanInput(db: Db, ws: string, a: LaunchInput): Promise<PlanInput> {
    const { seg, existingId, isNew } = await resolveSegment(db, ws, a);
    const msgs = await resolveMessages(db, ws, a);
    const profile = await loadProfile(db, ws);
    const steps: StepInput[] = [];
    const add = (s: StepInput) => { steps.push(s); return steps.length; };

    let segRef: string | null = existingId;
    if (isNew) {
        const n = a.new_segment as any;
        const n1 = add({ tool: "add_icp_segment", title: `Add the audience "${seg.name}" to your Business Profile`, args: { name: seg.name, ...(n.summary ? { summary: n.summary } : {}), ...(seg.titles.length ? { titles: seg.titles } : {}), ...(seg.industries.length ? { industries: seg.industries } : {}), ...(arr(n.company_sizes).length ? { company_sizes: arr(n.company_sizes) } : {}), ...(seg.regions.length ? { regions: seg.regions } : {}), ...(seg.pains.length ? { pains: seg.pains } : {}), ...(seg.exclusions.length ? { exclusions: seg.exclusions } : {}), ...(seg.angle ? { angle: seg.angle } : {}), reason: "Launch outreach plan" } });
        segRef = `@step:${n1}`;
    }
    // The audience list: an existing one the person named, or a new Daily ICP leads sheet. Never a keyword search sheet (owner's rule, 2026-11-15).
    let sheetRef: string;
    if (a.lead_sheet_id) {
        const row: any = await db.queryOne(`SELECT id FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [a.lead_sheet_id, ws]);
        if (!row) throw new ToolNotFound("Lead sheet");
        sheetRef = String(row.id);
    }
    else {
        if (!dailyLeadsEnabled()) throw new ToolRefused(NO_LIST, "invalid");
        const jobs = [...new Set((a.job_keywords ?? []).map((k) => clip(String(k).trim(), 80)).filter((k) => k.length >= 2))].slice(0, 5);
        if (jobs.length === 0) throw new ToolRefused(`A new audience list is a Daily ICP leads sheet: give job_keywords, 1 to 5 roles a company that needs this would be hiring for. ${NO_LIST}`, "invalid");
        const titles = [...new Set(seg.titles.map((t) => clip(t, 60)).filter((t) => t.length >= 2))].slice(0, 12);
        const industries = [...new Set(seg.industries.map((t) => clip(t, 80)).filter((t) => t.length >= 2))].slice(0, 10);
        const n = add({
            tool: "create_lead_sheet", title: `Create the Daily ICP leads list "${clip(a.name, 40)}" (it finds new people every day once you confirm it)`,
            args: { name: clip(a.name, 50), source_type: "icp_daily", linkedin_account_id: a.linkedin_account_id, icp: { job_keywords: jobs, ...(titles.length ? { decision_maker_titles: titles } : {}), ...(industries.length ? { industries } : {}) } },
        });
        sheetRef = `@step:${n}`;
    }
    const campaign = add({
        tool: "create_campaign_draft", title: `Create the campaign draft "${clip(a.name, 40)}"${msgs.from_library.length ? " from your templates" : ""}`,
        args: {
            name: clip(a.name, CAMPAIGN_NAME_MAX), lead_sheet_id: sheetRef, linkedin_account_ids: [a.linkedin_account_id],
            ...(msgs.connection_note ? { connection_note: msgs.connection_note } : {}), ...(msgs.follow_ups.length ? { follow_ups: msgs.follow_ups } : {}), schedule: a.schedule, ...(a.daily_limit ? { daily_limit: a.daily_limit } : {}),
        },
    });
    if (a.reply_bot !== false) {
        const rl = profile.profile.red_lines;
        const persona = clip([profile.profile.what_we_do && `You reply for a team that ${profile.profile.what_we_do.replace(/^we\s+/i, "")}`, seg.angle && `For ${seg.name}, lead with: ${seg.angle}`].filter(Boolean).join(". "), 1900);
        const banned = [...new Set(rl.forbidden_topics.map((t) => clip(t, 100)))].slice(0, 50);
        const settings: Record<string, unknown> = { goal: "book_meeting", ...(persona ? { persona } : {}), ...(banned.length ? { banned_topics: banned } : {}) };
        add({ tool: "propose_bot_config", title: "Prepare the reply bot draft for this campaign", args: { scope: "campaign", campaign_id: `@step:${campaign}`, settings, reason: "Launch outreach plan" } });
    }
    if (a.meeting_type) {
        add({
            tool: "propose_booking_setup", title: `Save the meeting type "${clip(a.meeting_type.name, 50)}" (inactive until you switch it on)`,
            args: { action: "create_meeting_type", name: a.meeting_type.name, duration_min: a.meeting_type.duration_min, location_kind: a.meeting_type.location_kind ?? "meet", ...(segRef ? { segment_ids: [segRef] } : {}), reason: "Launch outreach plan" },
        });
    }
    if (a.save_funnel !== false) add({ tool: "create_campaign_funnel", title: "Save a funnel for this campaign", args: { campaign_id: `@step:${campaign}`, name: clip(`${a.name}: outreach`, 80) } });
    if (a.check_setup !== false) add({ tool: "check_setup_against_sops", title: "Check the new setup against your SOPs", args: {} });
    const lib = msgs.from_library.length ? `wording from ${msgs.from_library.length} Message Library template${msgs.from_library.length === 1 ? "" : "s"}` : "a drafted sequence you can edit";
    return {
        title: `Launch outreach for ${clip(seg.name, 80)}`,
        summary: `Sets up everything as drafts: ${isNew ? "the audience, " : ""}a lead sheet, a campaign (${lib}), the reply bot draft${a.meeting_type ? ", a meeting type" : ""}, a funnel and a check against your SOPs. Nothing is imported, sent or started: you press Start.`,
        steps,
    };
}

export async function planLaunch(db: Db, ctx: PlanCtx, input: LaunchInput, deps: PlanDeps): Promise<PlanView> {
    return createPlan(db, ctx, await buildLaunchPlanInput(db, ctx.workspaceId, input), deps);
}

// ---- the checklist ------------------------------------------------------------------------------------------------------------------

export type ChecklistItem = { key: string; label: string; state: "ok" | "todo" | "info"; detail: string; href: string | null };

/**
 * "What is still needed before you press Start", for the campaign a plan made. Every line is read from the campaign and its senders now, so it is true
 * today, not when the plan ran. The last line is the reminder that limits are the account's own and that Pluto cannot change them.
 */
export async function launchChecklist(db: Db, ws: string, campaignId: string): Promise<{ campaign: { id: string; name: string; status: string; href: string }; items: ChecklistItem[] } | null> {
    const c = (await db.queryOne(`SELECT id, name, status, linkedin_account_ids, linkedin_account_id, follow_up_messages, working_hours, message_template, lead_sheet_id, total_leads, daily_limit FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, ws])) as any;
    if (!c) return null;
    const ids: string[] = parseJson<string[]>(c.linkedin_account_ids, []).length ? parseJson<string[]>(c.linkedin_account_ids, []) : c.linkedin_account_id ? [String(c.linkedin_account_id)] : [];
    const accounts = ids.length ? ((await db.query(`SELECT id, account_name, COALESCE(status, 'active') AS status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND id IN (${ids.map(() => "?").join(",")}))`, [ws, ...ids])) as any[]) : [];
    const healthy = accounts.filter((a) => a.status === "active");
    const hours = parseJson<any>(c.working_hours, null);
    const days = hours ? Object.values(hours.days && typeof hours.days === "object" ? hours.days : hours).filter((d: any) => d && d.active === true).length : 0;
    const follow = parseJson<any[]>(c.follow_up_messages, []).filter((m) => m && String(m.message ?? "").trim()).length;
    const sheet = c.lead_sheet_id ? ((await db.queryOne(`SELECT lead_count, import_status, type FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [c.lead_sheet_id, ws])) as any) : null;
    const leads = Number(sheet?.lead_count ?? c.total_leads ?? 0);
    const href = `/campaigndetails?id=${encodeURIComponent(c.id)}`;
    const items: ChecklistItem[] = [
        healthy.length > 0
            ? { key: "accounts", label: "Sender account connected", state: "ok", detail: `${healthy.map((a) => a.account_name).join(", ")} ${healthy.length === 1 ? "is" : "are"} connected and healthy.`, href: null }
            : { key: "accounts", label: "Sender account connected", state: "todo", detail: accounts.length ? "The sender account needs reconnecting. Only you can do that." : "The campaign has no sender account.", href: "/accounts" },
        days > 0 ? { key: "hours", label: "Working hours set", state: "ok", detail: `The campaign sends on ${days} day${days === 1 ? "" : "s"} a week, inside the hours you approved.`, href: null } : { key: "hours", label: "Working hours set", state: "todo", detail: "No working day is switched on, so the campaign cannot send.", href },
        leads > 0 ? { key: "audience", label: "People to contact", state: "ok", detail: `${leads} ${leads === 1 ? "person is" : "people are"} in the lead sheet.`, href: null }
            : { key: "audience", label: "People to contact", state: "todo", detail: sheet?.type === "icp_daily" ? "The Daily ICP leads list is still empty. Once you confirm it, it finds new people every day by itself; check back tomorrow." : "The lead sheet is empty. Press Import on the sheet to pull people from LinkedIn (the sender's daily import limit applies).", href: c.lead_sheet_id ? `/lists/${c.lead_sheet_id}` : "/lists" },
        c.message_template || follow > 0 ? { key: "messages", label: "Messages read and checked", state: "info", detail: `${c.message_template ? "A connection note" : "No connection note"} and ${follow} follow-up${follow === 1 ? "" : "s"}. They passed the Message Library checks. Read them once before you start: the wording from your answers is a first draft.`, href } : { key: "messages", label: "Messages read and checked", state: "todo", detail: "The campaign has no message yet.", href },
        { key: "limits", label: "Limits understood", state: "info", detail: `${c.daily_limit ? `This campaign is capped at ${c.daily_limit} sends a day. ` : ""}Each LinkedIn account also has its own weekly limits, which apply on top and which Pluto cannot change.`, href: null },
        c.status === "draft" ? { key: "start", label: "Press Start when you are ready", state: "info", detail: "The campaign is a draft. Starting it is always your decision, on the campaign page.", href } : { key: "start", label: "Campaign status", state: "info", detail: `The campaign is ${c.status}.`, href },
    ];
    return { campaign: { id: String(c.id), name: String(c.name), status: String(c.status), href }, items };
}
