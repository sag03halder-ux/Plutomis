/**
 * UI blocks: small, typed cards Pluto chat draws for a tool result that has no card of its own (a list of campaigns, a funnel, a setup score,
 * free booking slots, audience segment proposals ...).
 *
 * The model never writes any of this. After a tool ran, `deriveUiBlock(tool, result)` builds the block from the tool's own result (the same data the
 * model got), then the block is parsed again with a strict zod schema: an allow-list of block kinds, every string capped, every array capped, no HTML,
 * links only to paths inside the app. A block that does not parse is dropped (the chat shows nothing instead of something wrong).
 * The browser renders each kind with its own component and never renders text as markup.
 */
import { z } from "zod";

const text = (n: number) => z.string().max(n);
const label = text(120);
/** A path inside the app only: starts with one slash, no scheme, no protocol-relative link. */
const href = z.string().max(300).regex(/^\/(?!\/)[^\s<>"'\\]*$/);
const tone = z.enum(["neutral", "good", "warn", "bad", "info"]);
export const QUESTION_TOPICS = ["campaign", "lead_sheet", "sender", "follow_up_mode"] as const;
export type QuestionTopic = (typeof QUESTION_TOPICS)[number];
const entity = z.enum(["campaign", "lead_sheet", "template", "doc", "file", "person", "company", "deal", "task", "meeting", "note", "playbook", "bot", "generic"]);

const fieldSchema = z.object({ label: text(60), value: text(300) }).strict();
const findingSchema = z.object({ severity: z.enum(["high", "medium", "low", "info"]), title: label, detail: text(300).optional(), href: href.optional() }).strict();
const listItemSchema = z.object({
    title: label, subtitle: text(200).optional(), badge: z.object({ label: text(40), tone }).strict().optional(), meta: z.array(text(80)).max(4).optional(), href: href.optional(),
}).strict();

export const uiBlockSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("list"), title: label, entity, total: z.number().int().min(0).max(100000).optional(), items: z.array(listItemSchema).max(30), empty: text(160).optional(), href: href.optional() }).strict(),
    z.object({ kind: z.literal("record"), title: label, entity, subtitle: text(200).optional(), status: z.object({ label: text(40), tone }).strict().optional(), fields: z.array(fieldSchema).max(12), checks: z.array(z.object({ label: text(160), ok: z.boolean(), hint: text(200).optional() }).strict()).max(12).optional(), href: href.optional() }).strict(),
    z.object({ kind: z.literal("metrics"), title: label, items: z.array(z.object({ label: text(60), value: text(40), hint: text(120).optional() }).strict()).max(12), note: text(240).optional(), href: href.optional() }).strict(),
    z.object({
        kind: z.literal("funnel"), title: label, period: text(60).optional(), total: z.number().int().min(0).optional(),
        stages: z.array(z.object({ label: text(60), count: z.number().int().min(0).nullable(), step_pct: z.number().min(0).max(1000).nullable().optional(), note: text(120).optional() }).strict()).max(14),
        findings: z.array(findingSchema).max(6).optional(), href: href.optional(),
    }).strict(),
    z.object({ kind: z.literal("findings"), title: label, score: z.number().min(0).max(100).nullable().optional(), items: z.array(findingSchema).max(15), empty: text(160).optional(), href: href.optional() }).strict(),
    z.object({ kind: z.literal("checklist"), title: label, score: z.number().min(0).max(100).nullable().optional(), done: z.number().int().min(0).optional(), total: z.number().int().min(0).optional(), next: text(200).optional(), items: z.array(z.object({ label: text(160), ok: z.boolean(), hint: text(200).optional(), href: href.optional() }).strict()).max(20), href: href.optional() }).strict(),
    z.object({ kind: z.literal("briefing"), title: label, summary: text(800).optional(), items: z.array(z.object({ title: label, detail: text(300).optional(), href: href.optional() }).strict()).max(10), href: href.optional() }).strict(),
    z.object({ kind: z.literal("slots"), title: label, timezone: text(60).optional(), meeting_type_id: text(64).optional(), slots: z.array(z.object({ starts_at: text(40), ends_at: text(40), label: text(80) }).strict()).max(24), note: text(200).optional() }).strict(),
    z.object({
        kind: z.literal("segments"), title: label, goal: text(40).optional(),
        segments: z.array(z.object({ name: label, summary: text(300).optional(), titles: z.array(text(80)).max(8), industries: z.array(text(80)).max(8), company_sizes: z.array(text(40)).max(6), evidence: z.array(text(160)).max(4).optional() }).strict()).max(6),
        note: text(200).optional(),
    }).strict(),
    z.object({ kind: z.literal("generic"), title: label, fields: z.array(fieldSchema).max(8), href: href.optional() }).strict(),
    // the campaign setup flow (feature flag XUPY_SETUP_FLOW): one quiet muted line for a read that carries no decision, and one question card
    z.object({ kind: z.literal("quiet"), text: text(200), tone: z.enum(["neutral", "bad"]).optional() }).strict(),
    z.object({
        kind: z.literal("question"), id: text(64), title: label, intro: text(240).optional(),
        questions: z.array(z.object({
            topic: z.enum(QUESTION_TOPICS), prompt: text(160), reason: text(200).optional(),
            options: z.array(z.object({ id: text(64), label, detail: text(240).optional(), meta: z.array(text(60)).max(3).optional(), recommended: z.boolean().optional(), kind: z.enum(["existing", "new"]).optional() }).strict()).min(1).max(6),
        }).strict()).min(1).max(4),
    }).strict(),
]);

export type UiBlock = z.infer<typeof uiBlockSchema>;
export const BLOCK_KINDS = ["list", "record", "metrics", "funnel", "findings", "checklist", "briefing", "slots", "segments", "generic", "quiet", "question"] as const;

const clip = (s: unknown, n: number): string => {
    const t = s == null ? "" : String(s).replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
};
const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const safeHref = (v: unknown): string | undefined => (typeof v === "string" && href.safeParse(v).success ? v : undefined);
const pct = (v: unknown) => (num(v) == null ? "n/a" : `${num(v)}%`);
const titleCase = (s: string) => s.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const campaignTone = (s: string) => (s === "active" ? "good" : s === "paused" ? "warn" : s === "draft" ? "info" : "neutral") as "good" | "warn" | "info" | "neutral";
const sev = (s: unknown): "high" | "medium" | "low" | "info" => (s === "high" || s === "medium" || s === "low" ? s : "info");

const finding = (f: any) => ({ severity: sev(f?.severity), title: clip(f?.title, 120), ...(f?.detail || f?.suggestion ? { detail: clip(f.detail ?? f.suggestion, 300) } : {}), ...(safeHref(f?.href ?? f?.link) ? { href: safeHref(f?.href ?? f?.link) } : {}) });

const slotLabel = (iso: string, tz?: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 40);
    try {
        return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: tz || "UTC", hour12: false }).format(d);
    } catch {
        return d.toISOString().slice(0, 16).replace("T", " ");
    }
};

type Builder = (r: any, args?: any) => unknown | null;

const BUILDERS: Record<string, Builder> = {
    list_campaigns: (r) => ({
        kind: "list", title: "Campaigns", entity: "campaign", total: num(r.count) ?? undefined, href: "/campaigns", empty: "No campaigns match.",
        items: arr(r.campaigns).slice(0, 30).map((c) => ({ title: clip(c.name, 120) || "Untitled", badge: { label: titleCase(String(c.status ?? "")), tone: campaignTone(String(c.status)) }, meta: [`${c.leads ?? 0} leads`, `${pct(c.accept_rate_pct)} accepted`, `${pct(c.reply_rate_pct)} replied`], href: safeHref(c.href) })),
    }),
    get_campaign_stats: (r) => {
        const c = r.campaign;
        if (!c) return null;
        return {
            kind: "metrics", title: clip(c.name, 100) || "Campaign", href: safeHref(c.href),
            items: [{ label: "Leads", value: String(c.leads ?? 0) }, { label: "Requests sent", value: String(c.requests_sent ?? 0) }, { label: "Accepted", value: String(c.accepted ?? 0), hint: pct(c.accept_rate_pct) }, { label: "Replies", value: String(c.replies ?? 0), hint: pct(c.reply_rate_pct) }],
        };
    },
    explain_campaign: (r) => {
        const n = r.numbers;
        if (!n) return null;
        return {
            kind: "metrics", title: clip(r.name, 100) || "Campaign explained", href: safeHref(r.href), note: arr(r.missing_before_start).length ? `Missing before it can start: ${arr(r.missing_before_start).slice(0, 4).map((m) => clip(m, 60)).join("; ")}` : r.can_start ? "Nothing is missing. A person starts it." : undefined,
            items: [{ label: "Leads", value: String(n.leads ?? 0) }, { label: "Requests sent", value: String(n.requests_sent ?? 0) }, { label: "Accepted", value: String(n.accepted ?? 0), hint: pct(n.accept_rate_pct) }, { label: "Replies", value: String(n.replies ?? 0), hint: pct(n.reply_rate_pct) }],
        };
    },
    get_funnel: (r) => ({
        kind: "funnel", title: "Funnel", period: clip(r.summary?.period, 60) || undefined, total: num(r.summary?.total_leads) ?? undefined, href: "/funnels",
        stages: arr(r.stages).filter((s) => s.tracked !== false).slice(0, 14).map((s) => ({ label: clip(s.stage, 60), count: num(s.leads), step_pct: num(s.step_pct), ...(s.waiting != null ? { note: `${s.waiting} waiting` } : {}) })),
        findings: arr(r.insights).slice(0, 3).map((i: any) => finding(typeof i === "string" ? { title: i } : i)),
    }),
    diagnose_funnel: (r) => ({
        kind: "funnel", title: "Funnel diagnosis", total: num(r.total_leads) ?? undefined, href: "/funnels",
        stages: arr(r.stages).slice(0, 14).map((s) => ({ label: clip(s.stage, 60), count: num(s.leads), step_pct: num(s.step_pct) })),
        findings: arr(r.findings).slice(0, 6).map(finding),
    }),
    get_workspace_overview: (r) => {
        const c = r.completeness;
        if (!c) return null;
        return { kind: "checklist", title: "Workspace overview", score: num(c.score_pct) ?? undefined, done: num(c.done) ?? undefined, total: num(c.total) ?? undefined, items: arr(c.items).slice(0, 20).map((i) => ({ label: clip(i.label, 160), ok: !!i.ok, ...(!i.ok && i.hint ? { hint: clip(i.hint, 200) } : {}), ...(safeHref(i.href) ? { href: safeHref(i.href) } : {}) })) };
    },
    get_setup_score: (r) => ({
        kind: "checklist", title: "Setup score", score: num(r.score) ?? undefined, done: num(r.done) ?? undefined, total: num(r.of) ?? undefined, href: safeHref(r.href),
        next: r.next_step?.label ? clip(r.next_step.label, 200) : typeof r.next_step === "string" ? clip(r.next_step, 200) : undefined,
        items: arr(r.items).slice(0, 20).map((i) => ({ label: clip(i.label, 160), ok: i.state === "done" || i.state === "ok" || i.ok === true, ...(i.detail ? { hint: clip(i.detail, 200) } : {}), ...(safeHref(i.opens) ? { href: safeHref(i.opens) } : {}) })),
    }),
    get_briefing: (r) => (r.exists === false ? null : { kind: "briefing", title: r.kind === "weekly" ? "Weekly briefing" : "Today's briefing", summary: clip(r.summary, 800) || undefined, href: "/copilot?tab=today", items: arr(r.items).slice(0, 10).map((i) => ({ title: clip(i.title, 120), ...(i.detail ? { detail: clip(i.detail, 300) } : {}), ...(safeHref(i.link) ? { href: safeHref(i.link) } : {}) })) }),
    list_alerts: (r) => ({ kind: "findings", title: "Alerts and opportunities", href: safeHref(r.href), empty: "Nothing needs your attention right now.", items: arr(r.alerts).slice(0, 15).map((a) => finding({ severity: a.severity, title: a.title, detail: a.detail, href: a.link })) }),
    run_brain_check: (r) => ({ kind: "findings", title: "Brain check", score: num(r.score) ?? undefined, href: safeHref(r.href), empty: "No open findings.", items: arr(r.top_findings).slice(0, 15).map(finding) }),
    list_brain_findings: (r) => ({ kind: "findings", title: "Brain check findings", score: num(r.score) ?? undefined, href: safeHref(r.href), empty: "No findings match.", items: arr(r.findings).slice(0, 15).map(finding) }),
    find_free_slots: (r, args) => {
        if (r.mode && r.mode !== "slots") return null;
        const slots = arr(r.slots).slice(0, 24).map((s) => ({ starts_at: clip(s.starts_at, 40), ends_at: clip(s.ends_at, 40), label: slotLabel(String(s.starts_at), r.host_timezone) }));
        return { kind: "slots", title: "Free times", timezone: clip(r.host_timezone, 60) || undefined, ...(args?.meeting_type_id ? { meeting_type_id: clip(args.meeting_type_id, 64) } : {}), slots, note: r.provider_degraded ? "The calendar did not answer fully, so some times may be missing." : undefined };
    },
    list_tasks: (r) => ({ kind: "list", title: "Tasks", entity: "task", href: "/tasks", empty: "No tasks match.", items: arr(r.tasks).slice(0, 30).map((t) => ({ title: clip(t.title, 120), subtitle: [t.key, t.assignee?.name].filter(Boolean).join(" · ") || undefined, badge: { label: titleCase(String(t.status ?? "")), tone: t.status === "done" ? "good" : t.status === "in_progress" ? "info" : "neutral" }, meta: [t.priority ? `Priority ${t.priority}` : "", t.due ? `Due ${String(t.due).slice(0, 10)}` : ""].filter(Boolean) })) }),
    search_crm: (r) => {
        const items: any[] = [
            ...arr(r.people?.items).map((p: any) => ({ title: clip(p.name, 120), subtitle: [p.headline, p.company].filter(Boolean).join(" at ").slice(0, 200) || undefined, ...(p.outreach_status ? { badge: { label: clip(p.outreach_status, 40), tone: "info" } } : {}), href: safeHref(p.href) })),
            ...arr(r.companies?.items).map((c: any) => ({ title: clip(c.name, 120), subtitle: [c.domain, c.industry].filter(Boolean).join(" · ") || undefined, href: safeHref(c.href) })),
        ];
        return { kind: "list", title: "People and companies", entity: "person", href: "/crm", empty: "Nothing matches.", items: items.slice(0, 30) };
    },
    get_person: (r) => {
        const p = r.person ?? r;
        if (!p?.name && !p?.full_name) return null;
        return { kind: "record", title: clip(p.name ?? p.full_name, 120), entity: "person", subtitle: [p.headline, p.company].filter(Boolean).join(" at ").slice(0, 200) || undefined, href: safeHref(p.href), fields: ([["Location", p.location], ["Email", p.email], ["Outreach", p.outreach_status], ["Last interaction", p.last_interaction && String(p.last_interaction).slice(0, 10)]] as [string, unknown][]).filter(([, v]) => v).map(([l, v]) => ({ label: l, value: clip(v, 200) })) };
    },
    list_files: (r) => ({ kind: "list", title: "Files", entity: "file", total: num(r.total) ?? undefined, href: "/files", empty: "No files match.", items: arr(r.files).slice(0, 30).map((f) => ({ title: clip(f.name, 120), meta: [clip(f.mime, 40), f.size_bytes != null ? `${Math.max(1, Math.round(Number(f.size_bytes) / 1024))} KB` : "", f.text_ready ? "Readable" : ""].filter(Boolean), href: safeHref(f.href) })) }),
    list_meetings: (r) => ({ kind: "list", title: "Meetings", entity: "meeting", href: "/calendar", empty: "No meetings in this range.", items: arr(r.meetings).slice(0, 30).map((m) => ({ title: clip(m.attendee, 100) || "Meeting", subtitle: m.starts_at ? slotLabel(String(m.starts_at)) + " UTC" : undefined, badge: { label: titleCase(String(m.status ?? "")), tone: m.status === "confirmed" ? "good" : m.status === "cancelled" ? "bad" : "neutral" }, meta: m.outcome && m.outcome !== "unknown" ? [`Outcome: ${clip(m.outcome, 30)}`] : undefined, href: safeHref(m.href) })) }),
    search_meeting_notes: (r) => ({ kind: "list", title: "Meeting notes", entity: "note", href: "/meeting-notes", empty: "No notes match.", items: arr(r.notes ?? r.results).slice(0, 30).map((n: any) => ({ title: clip(n.title ?? n.name, 120) || "Meeting note", subtitle: clip(n.summary ?? n.snippet, 200) || undefined, meta: n.date ? [String(n.date).slice(0, 10)] : undefined, href: safeHref(n.href) ?? (n.id ? `/meeting-notes/${encodeURIComponent(String(n.id))}` : undefined) })) }),
    list_playbooks: (r) => ({ kind: "list", title: "Playbooks", entity: "playbook", href: safeHref(r.href), empty: "No playbooks yet.", items: arr(r.playbooks).slice(0, 30).map((p) => ({ title: clip(p.name, 120), badge: { label: titleCase(String(p.status ?? "")), tone: p.status === "active" ? "good" : "neutral" }, meta: [`${p.rules ?? 0} rules`, p.waiting ? `${p.waiting} waiting` : ""].filter(Boolean) })) }),
    list_bot_waiting: (r) => ({ kind: "metrics", title: "Bot queue", href: safeHref(r.review_page), items: [{ label: "Drafts waiting", value: String(r.waiting?.drafts ?? 0) }, { label: "Needs a person", value: String(r.waiting?.handoffs ?? 0) }] }),
    analyze_best_customers: (r) => {
        if (r.enough_data === false) return { kind: "generic", title: "Best customers", fields: [{ label: "Result", value: "Not enough leads yet to say anything reliable." }] };
        const proposals = arr(r.segment_proposals).slice(0, 6);
        if (!proposals.length) return null;
        return {
            kind: "segments", title: "Audience segments from your best customers", goal: clip(r.goal, 40) || undefined, note: "Nothing is saved until you accept and confirm.",
            segments: proposals.map((p) => ({ name: clip(p.profile_segment?.name, 120) || "Segment", summary: clip(p.profile_segment?.summary, 300) || undefined, titles: arr(p.profile_segment?.titles).slice(0, 8).map((t) => clip(t, 80)), industries: arr(p.profile_segment?.industries).slice(0, 8).map((t) => clip(t, 80)), company_sizes: arr(p.profile_segment?.company_sizes).slice(0, 6).map((t) => clip(t, 40)),
                evidence: [...arr(p.evidence?.titles).slice(0, 2).map((e: any) => `${clip(e.value, 40)}: ${e.best ?? e.count ?? ""} best`), ...arr(p.evidence?.industries).slice(0, 1).map((e: any) => `${clip(e.value, 40)}: ${e.best ?? e.count ?? ""} best`)].map((x) => clip(x, 160)).filter((x) => !x.endsWith(": ")) })),
        };
    },
    get_campaign_definition: (r) => {
        const c = r.campaign;
        if (!c) return null;
        const sch = r.schedule;
        return {
            kind: "record", title: clip(c.name, 120) || "Campaign", entity: "campaign", status: { label: titleCase(String(c.status ?? "")), tone: campaignTone(String(c.status)) }, href: safeHref(c.href),
            fields: [
                { label: "Audience", value: r.audience ? `${clip(r.audience.name, 80)} (${r.audience.leads} leads)` : "No lead sheet yet" },
                { label: "Sender", value: arr(r.senders).map((x: any) => clip(x.name, 60)).join(", ") || "None" },
                { label: "Schedule", value: sch ? `${arr(sch.days).join(", ")} ${sch.from ?? ""} to ${sch.to ?? ""} (${sch.timezone})` : "Always on" },
                { label: "Daily cap", value: r.daily_limit == null ? "None" : String(r.daily_limit) },
                { label: "Follow-ups", value: `${arr(r.linkedin_follow_ups).length} on LinkedIn, ${arr(r.email_follow_ups).length} by email, ${r.ai_follow_ups ?? 0} written by AI` },
            ].map((f) => ({ ...f, value: clip(f.value, 300) })),
        };
    },
    list_follow_ups: (r) => ({
        kind: "list", title: `Follow-ups of ${clip(r.campaign?.name, 80) || "the campaign"}`, entity: "campaign", total: num(r.count) ?? undefined, href: safeHref(r.campaign?.href), empty: "No follow-ups yet.",
        items: arr(r.follow_ups).slice(0, 10).map((s: any) => ({ title: `${s.position}. ${s.mode === "ai_sop" ? "Pluto follow-ups" : "Fixed text"}`, subtitle: s.mode === "ai_sop" ? (s.goal ? `Goal: ${clip(s.goal, 160)}` : "No goal yet") : clip(s.text, 160) || undefined, badge: { label: s.mode === "ai_sop" ? "AI" : "Fixed", tone: s.mode === "ai_sop" ? "info" : "neutral" }, meta: [`${s.delay_days ? `${s.delay_days} d` : "0 d"} after ${s.position === 1 ? "connect" : "previous"}`] })),
    }),
};

/** Tools whose result is for the model only (instructions, raw text): no card. */
const NO_CARD = new Set(["load_skill", "list_post_options", "read_file", "read_message_thread", "get_bot_draft", "draft_message", "get_playbook", "list_playbook_actions", "get_business_profile", "recall_memory", "get_post", "get_doc", "read_doc"]);

const humanize = (name: string) => titleCase(name);

/** A compact card for a tool with no builder: its title, up to six plain fields from the result, and a link when it gave an in-app one. */
function genericBlock(tool: string, title: string | undefined, r: any): unknown | null {
    const fields: { label: string; value: string }[] = [];
    for (const [k, v] of Object.entries(r ?? {})) {
        if (fields.length >= 6) break;
        if (["ok", "note", "untrusted_data", "href", "url", "open_url", "action_id"].includes(k)) continue;
        if (typeof v === "string" && v.trim()) fields.push({ label: clip(titleCase(k), 60), value: clip(v, 200) });
        else if (typeof v === "number" || typeof v === "boolean") fields.push({ label: clip(titleCase(k), 60), value: String(v) });
    }
    const link = safeHref(r?.href) ?? safeHref(r?.open_url);
    if (fields.length === 0 && !link) return null;
    return { kind: "generic", title: clip(title ?? humanize(tool), 120), fields, ...(link ? { href: link } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Quiet lines: a read that carries no decision is one muted line, not a card of raw key and value rows
// ---------------------------------------------------------------------------------------------------------------------------------------------

const QUIET_WHAT: Record<string, string> = {
    list_docs: "your docs", list_canvases: "your canvases", read_canvas: "the canvas", list_follow_up_sops: "your SOP documents", list_lead_sheets: "your lead sheets", list_meeting_types: "your meeting types",
    search_workspace: "your workspace", count_matching_leads: "matching leads", list_templates: "your templates", get_setup: "your setup", get_business_profile: "your Business Profile",
};
/** Legacy reads that return no card of their own (the suite tools say it with `effect: "read"`). */
export const LEGACY_QUIET_READS = new Set(["list_docs", "list_canvases", "read_canvas"]);

const quietWhat = (tool: string) => QUIET_WHAT[tool] ?? tool.replace(/^(list|get|read|search|find|count|check|discover)_/, "").replace(/_/g, " ");

/** One muted line for a finished read: "Checked your docs: none found". The tool can say it itself with `summary_line`. */
export function quietBlock(tool: string, r: any): unknown | null {
    if (typeof r?.summary_line === "string" && r.summary_line.trim()) return { kind: "quiet", text: clip(r.summary_line, 200) };
    const count = num(r?.count) ?? num(r?.total) ?? (Array.isArray(r?.docs) ? r.docs.length : null);
    const tail = count === 0 ? "none found" : count != null ? String(count) : "done";
    return { kind: "quiet", text: `Checked ${quietWhat(tool)}: ${tail}` };
}

/** The question card for ask_choice (built by the server from the person's own records, see tools-copilot-flow.ts). Null when it does not pass the schema. */
export function questionBlock(q: { id: string; title: string; intro?: string; questions: unknown[] }): { type: "block"; data: UiBlock } | null {
    const parsed = uiBlockSchema.safeParse({ kind: "question", id: q.id, title: q.title, ...(q.intro ? { intro: clip(q.intro, 240) } : {}), questions: q.questions });
    return parsed.success ? { type: "block", data: parsed.data } : null;
}

/**
 * The card for a finished tool call, or null. Never throws, never returns anything that did not pass the schema.
 * `title` is the tool's own title (SuiteTool.title); `args` the validated arguments the model passed (read only, for ids the card needs).
 */
export function deriveUiBlock(tool: string, result: unknown, opts: { title?: string; args?: unknown; quiet?: boolean; effect?: string } = {}): { type: "block"; data: UiBlock } | null {
    try {
        const r: any = result;
        if (!r || typeof r !== "object" || r.ok === false || NO_CARD.has(tool)) return null;
        let args: any;
        try { args = typeof opts.args === "string" ? JSON.parse(opts.args) : opts.args; } catch { args = undefined; }
        const build = BUILDERS[tool];
        // with the setup flow on, a read tool without a card of its own is one quiet line instead of a raw "Count 0" card
        const quiet = opts.quiet && !build && (opts.effect === "read" || LEGACY_QUIET_READS.has(tool));
        const candidate = build ? build(r, args) : quiet ? quietBlock(tool, r) : genericBlock(tool, opts.title, r);
        if (!candidate) return null;
        const parsed = uiBlockSchema.safeParse(candidate);
        return parsed.success ? { type: "block", data: parsed.data } : null;
    } catch {
        return null;
    }
}
