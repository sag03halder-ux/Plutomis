/**
 * The deterministic checks of the Brain Check v1. Pure functions over `Inputs` (collect.ts): no database, no model, so every one is table-testable.
 * Each finding carries evidence from both sides (what the profile or SOP says, and the actual setting or text with a deep link) and, where a safe fix
 * exists, a fix proposal (kind + payload) that fixes.ts previews and applies only after a person confirms.
 *
 *   i    red lines against messages: templates, campaign messages, queued drafts, bot persona and instructions, bot knowledge, content setup texts
 *   iii  ICP segments against lead sheet and campaign filters
 *   v    content automation: keywords against forbidden topics, the voice's avoid list against the red-line words
 *   vi   booking: segments without meeting types, meeting types without availability, default type missing
 *   vii  setup completeness
 *   viii coverage gaps (questions no passage answers), ranked by frequency
 */
import {
    clip, findClaim, findTerm, fingerprint, fold, judgeAudience, filterTerms, rankCoverageGaps, type CoverageGap, type FindingDraft, type Severity,
} from "../../lib/brain-check.js";
import { campaignSendProblems } from "../dashboard/attention-rules.js";
import type { CampaignRow, Inputs } from "./collect.js";
import { SOP_ROLES } from "./sources.js";

const PROFILE_HREF = "/settings?tab=business-profile";
const DAY = 86_400_000;

type Surface = { key: string; kind: "template" | "campaign" | "draft" | "bot" | "knowledge" | "content"; label: string; text: string; href: string; live: boolean; instruction: boolean };

export function surfacesOf(i: Inputs): Surface[] {
    const out: Surface[] = [];
    for (const t of i.templates) out.push({ key: `template:${t.id}`, kind: "template", label: `Template "${clip(t.name, 60)}"`, text: `${t.subject}\n${t.message}`, href: "/templates", live: false, instruction: false });
    for (const c of i.campaigns) {
        const live = c.status === "active";
        for (const m of c.messages) out.push({ key: `campaign:${c.id}:${m.field}`, kind: "campaign", label: `${m.label} of campaign "${clip(c.name, 50)}"`, text: m.text, href: `/campaigndetails?id=${encodeURIComponent(c.id)}`, live, instruction: false });
    }
    for (const d of i.drafts) out.push({ key: `draft:${d.id}`, kind: "draft", label: "A reply draft waiting for review", text: d.text, href: "/bot/review", live: true, instruction: false });
    const s = i.bot.settings;
    if (s.persona) out.push({ key: "bot:persona", kind: "bot", label: "Bot persona", text: s.persona, href: "/bot", live: true, instruction: true });
    if (s.instructions) out.push({ key: "bot:instructions", kind: "bot", label: "Bot instructions", text: s.instructions, href: "/bot", live: true, instruction: true });
    for (const o of i.bot.overrides) {
        const name = i.campaigns.find((c) => c.id === o.campaign_id)?.name ?? "a campaign";
        if (o.persona) out.push({ key: `bot:${o.campaign_id}:persona`, kind: "bot", label: `Bot persona of "${clip(name, 50)}"`, text: o.persona, href: `/campaigndetails?id=${encodeURIComponent(o.campaign_id)}`, live: true, instruction: true });
        if (o.instructions) out.push({ key: `bot:${o.campaign_id}:instructions`, kind: "bot", label: `Bot instructions of "${clip(name, 50)}"`, text: o.instructions, href: `/campaigndetails?id=${encodeURIComponent(o.campaign_id)}`, live: true, instruction: true });
    }
    for (const k of i.bot.items) out.push({ key: `knowledge:${k.id}`, kind: "knowledge", label: `Bot knowledge: ${clip(k.title, 60)}`, text: `${k.title}\n${k.body}`, href: "/bot", live: k.enabled, instruction: false });
    const v = i.content.voice;
    if (v) {
        for (const [f, label] of [["voice_prompt", "Voice description"], ["system_prompt", "Post system prompt"], ["required_elements", "Required elements"], ["sop_content", "Post rules"]] as const) {
            if (v[f]) out.push({ key: `content:${f}`, kind: "content", label: `Content setup: ${label}`, text: v[f], href: "/content-automation/setup", live: true, instruction: true });
        }
    }
    for (const f of i.content.feed_prompts) out.push({ key: `content:feed:${f.id}`, kind: "content", label: "Content setup: comment rules", text: f.ai_prompt, href: "/content-automation/setup", live: true, instruction: true });
    return out;
}

// ---------------------------------------------------------------------------
// i and v: red lines
// ---------------------------------------------------------------------------

export function checkRedLines(i: Inputs): FindingDraft[] {
    const rl = i.profile?.profile.red_lines;
    if (!rl) return [];
    const terms = [
        ...rl.forbidden_words.map((t) => ({ t, k: "word" as const })),
        ...rl.forbidden_claims.map((t) => ({ t, k: "claim" as const })),
        ...rl.forbidden_topics.map((t) => ({ t, k: "topic" as const })),
    ];
    if (terms.length === 0) return [];
    const out: FindingDraft[] = [];
    for (const s of surfacesOf(i)) {
        let perSurface = 0;
        for (const { t, k } of terms) {
            if (perSurface >= 3) break;
            const hit = k === "claim" ? findClaim(s.text, t, { allowNegated: s.instruction }) : findTerm(s.text, t, { allowNegated: s.instruction });
            if (!hit) continue;
            perSurface++;
            const similar = hit.variant === "similar";
            const severity: Severity = k === "topic" ? (s.live ? "medium" : "low") : similar ? "medium" : s.live ? "high" : "medium";
            const area = s.kind === "content" ? "content" : "messaging";
            const what = k === "word" ? "A word you never use" : k === "claim" ? (similar ? "Something close to a claim you never make" : "A claim you never make") : "A topic you never discuss";
            out.push({
                fingerprint: fingerprint("redline", s.key, k, fold(t)), check_id: s.kind === "content" ? "content.redline" : "redline", area, severity,
                title: `${what} appears in ${s.label}`,
                detail: `${k === "word" ? "The word" : k === "claim" ? "The claim" : "The topic"} "${t}" is on your red lines${hit.variant === "exact" ? "" : ` (matched as ${hit.variant === "inflected" ? "a different form of the word" : hit.variant === "leet" ? "a disguised spelling" : hit.variant === "spaced" ? "spelled out with spaces" : "similar wording"})`}. ${s.live ? "It is in use now." : "It is not in use yet."}`,
                evidence: { expected: { label: `Business profile: red lines (${k === "word" ? "words" : k === "claim" ? "claims" : "topics"})`, quote: t }, actual: { label: s.label, text: hit.snippet, href: s.href } },
                fix: null,
            });
        }
    }
    return out.slice(0, 80);
}

export function checkContent(i: Inputs): FindingDraft[] {
    const out: FindingDraft[] = [];
    const rl = i.profile?.profile.red_lines;
    if (rl) {
        for (const kw of i.content.keywords) {
            const topic = rl.forbidden_topics.find((t) => findTerm(kw, t));
            if (!topic) continue;
            out.push({
                fingerprint: fingerprint("content.keyword", fold(kw), fold(topic)), check_id: "content.keyword_topic", area: "content", severity: "medium",
                title: `A content keyword touches a topic you never discuss`,
                detail: `The keyword "${kw}" is used to find trends and posts to engage with, and "${topic}" is a red-line topic.`,
                evidence: { expected: { label: "Business profile: red lines (topics)", quote: topic }, actual: { label: "Content setup: keywords", text: kw, href: "/content-automation/setup" } }, fix: null,
            });
        }
        const avoid = new Set((i.content.voice?.forbidden_words ?? "").split(/[,;\n]/).map((w) => fold(w)).filter(Boolean));
        const profileAvoid = new Set((i.profile?.default_voice?.forbidden_words ?? []).map(fold));
        if (i.content.voice) {
            const missing = rl.forbidden_words.filter((w) => !avoid.has(fold(w)) && !profileAvoid.has(fold(w)));
            if (missing.length > 0) {
                out.push({
                    fingerprint: fingerprint("content.avoid", missing.map(fold).sort().join("|")), check_id: "content.avoid_list", area: "content", severity: "medium",
                    title: "The post voice does not avoid all your red-line words",
                    detail: `${missing.length} red-line word${missing.length === 1 ? " is" : "s are"} missing from the voice's "words to avoid" list, so generated posts may use ${missing.length === 1 ? "it" : "them"}. Add ${missing.length === 1 ? "it" : "them"} to the voice in the Business profile.`,
                    evidence: { expected: { label: "Business profile: red lines (words)", quote: missing.slice(0, 8).join(", ") }, actual: { label: "Content setup: words to avoid", text: [...avoid].slice(0, 12).join(", ") || "(empty)", href: PROFILE_HREF } }, fix: null,
                });
            }
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// iii: audience
// ---------------------------------------------------------------------------

export function checkAudience(i: Inputs): FindingDraft[] {
    const segs = (i.profile?.segments ?? []).map((s) => ({ id: s.id, name: s.name, titles: s.titles, industries: s.industries, exclusions: s.exclusions }));
    if (segs.length === 0) return [];
    const out: FindingDraft[] = [];
    const seen = new Set<string>();
    const consider = (kind: "sheet" | "campaign", id: string, name: string, selected: unknown, keywords: unknown, live: boolean, href: string) => {
        const f = filterTerms(selected, keywords);
        const v = judgeAudience(f, segs);
        if (v.kind === "ok" || v.kind === "unchecked") return;
        const label = kind === "sheet" ? `Lead sheet "${clip(name, 60)}"` : `Campaign "${clip(name, 60)}"`;
        const filt = [f.titles.length ? `titles: ${f.titles.slice(0, 6).join(", ")}` : "", f.industries.length ? `industries: ${f.industries.slice(0, 6).join(", ")}` : ""].filter(Boolean).join("; ");
        if (v.kind === "excluded") {
            out.push({
                fingerprint: fingerprint("audience", kind, id, "excluded", fold(v.term)), check_id: "audience.excluded", area: "audience", severity: live ? "high" : "medium",
                title: `${label} targets an audience you exclude`,
                detail: `It filters on the ${v.on} "${v.term}", which the segment "${v.segment}" lists as an exclusion.`,
                evidence: { expected: { label: `Segment "${v.segment}": exclusions`, quote: v.term }, actual: { label, text: filt, href } }, fix: null,
            });
        } else {
            const best = segs.map((s) => `${s.name}: ${[...s.titles.slice(0, 3), ...s.industries.slice(0, 2)].join(", ")}`).slice(0, 3).join(" | ");
            out.push({
                fingerprint: fingerprint("audience", kind, id, "no_overlap"), check_id: "audience.no_overlap", area: "audience", severity: live ? "medium" : "low",
                title: `${label} does not match any audience segment`,
                detail: "None of the job titles or industries it filters on appear in an ICP segment of the Business profile, so it may be reaching the wrong people (or the profile is out of date).",
                evidence: { expected: { label: "Business profile: audience segments", quote: best }, actual: { label, text: filt, href } }, fix: null,
            });
        }
    };
    for (const s of i.sheets) {
        const live = s.campaign_ids.some((id) => i.campaigns.find((c) => c.id === id)?.status === "active");
        seen.add(s.id);
        consider("sheet", s.id, s.name, s.selected_filters, s.keywords, live, `/lists/${s.id}`);
    }
    for (const c of i.campaigns) {
        if (c.lead_sheet_id && seen.has(c.lead_sheet_id)) continue;
        consider("campaign", c.id, c.name, c.selected_filters, c.keywords, c.status === "active", `/campaigndetails?id=${encodeURIComponent(c.id)}`);
    }
    return out.slice(0, 40);
}

// ---------------------------------------------------------------------------
// vi: booking
// ---------------------------------------------------------------------------

export function checkBooking(i: Inputs): FindingDraft[] {
    const out: FindingDraft[] = [];
    const href = "/calendar?tab=settings";
    const active = i.meetingTypes.filter((m) => m.is_active);
    const bookable = active.filter((m) => !m.link_only_url);
    for (const seg of i.profile?.segments ?? []) {
        if (active.some((m) => m.segment_ids.includes(seg.id))) continue;
        const specific = bookable.filter((m) => m.segment_ids.length > 0)[0];
        const anyType = active.some((m) => m.segment_ids.length === 0);
        out.push({
            fingerprint: fingerprint("booking.segment", seg.id), check_id: "booking.segment_without_type", area: "booking", severity: anyType ? "low" : "medium",
            title: `No meeting type is made for ${seg.name}`,
            detail: anyType ? "Leads of this segment get the general meeting type. A type made for them (length, host) would suit them better." : "There is no active meeting type, so the booking bot has nothing to offer these leads.",
            evidence: { expected: { label: `Business profile: segment "${seg.name}"`, quote: clip([seg.summary, seg.titles.slice(0, 4).join(", ")].filter(Boolean).join(". "), 200) || seg.name }, actual: { label: "Meeting types", text: active.length ? active.map((m) => m.name).join(", ") : "(none)", href } },
            fix: specific ? { kind: "meeting_type_assign_segment", label: `Offer ${specific.name} to ${seg.name}`, payload: { meeting_type_id: specific.id, segment_id: seg.id } } : null,
        });
    }
    for (const m of bookable) {
        const sched = m.schedule_id ? i.schedules.find((s) => s.id === m.schedule_id) : i.schedules.find((s) => s.user_id === m.host_user_id && s.is_default) ?? i.schedules.find((s) => s.user_id === m.host_user_id);
        if (!sched || sched.weekly_rules === 0) {
            out.push({
                fingerprint: fingerprint("booking.availability", m.id), check_id: "booking.no_availability", area: "booking", severity: "high",
                title: `Nobody can book "${m.name}": it has no availability`,
                detail: sched ? "Its schedule has no open hours." : "Its host has no availability schedule.",
                evidence: { expected: { label: "A meeting type needs open hours", quote: "At least one weekly slot" }, actual: { label: `Meeting type "${m.name}"`, text: sched ? "Schedule with no open hours" : "No schedule", href } }, fix: null,
            });
        }
    }
    if (bookable.length > 0 && !active.some((m) => m.is_bot_default) && i.bot.inUse) {
        out.push({
            fingerprint: fingerprint("booking.default"), check_id: "booking.no_default", area: "booking", severity: "medium",
            title: "No default meeting type for the bot",
            detail: "The bot proposes the default meeting type when nothing else fits. Without one it may offer an unsuitable meeting.",
            evidence: { expected: { label: "The booking bot needs a default", quote: "One meeting type marked as the bot's default" }, actual: { label: "Meeting types", text: bookable.map((m) => m.name).join(", "), href } }, fix: null,
        });
    }
    if (active.length === 0 && i.bot.inUse && i.bot.settings.goal === "book_meeting") {
        out.push({
            fingerprint: fingerprint("booking.none"), check_id: "booking.no_types", area: "booking", severity: "medium",
            title: "The bot's goal is to book meetings but there is no meeting type",
            detail: "Create a meeting type so the bot has something to offer.",
            evidence: { expected: { label: "Bot goal", quote: "Book a meeting" }, actual: { label: "Meeting types", text: "(none)", href } }, fix: null,
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// vii: setup completeness
// ---------------------------------------------------------------------------

export function checkCompleteness(i: Inputs, now = Date.now()): FindingDraft[] {
    const out: FindingDraft[] = [];
    const accounts = new Map(i.accounts.map((a) => [a.id, { id: a.id, status: a.status }]));
    for (const c of i.campaigns.filter((x) => x.status === "active")) {
        const href = `/campaigndetails?id=${encodeURIComponent(c.id)}`;
        const label = `Campaign "${clip(c.name, 60)}"`;
        const problems = campaignSendProblems({ linkedin_account_ids: c.account_ids, flow_settings: c.flow_settings, follow_up_messages: c.follow_up_count ? [{ message: "x" }] : [], working_hours: c.working_hours }, accounts);
        for (const p of problems) {
            if (p.code === "follow_up_empty") continue; // reported below with its own wording
            out.push({
                fingerprint: fingerprint("setup.campaign", c.id, p.code), check_id: `setup.campaign_${p.code}`, area: "setup", severity: "high",
                title: `${label} cannot send`, detail: p.text,
                evidence: { expected: { label: "A running campaign needs", quote: p.code === "no_working_day" ? "At least one working day" : "A connected LinkedIn account" }, actual: { label, text: p.text, href } }, fix: null,
            });
        }
        if (c.follow_up_count === 0) {
            out.push({
                fingerprint: fingerprint("setup.followup", c.id), check_id: "setup.no_follow_up", area: "setup", severity: "medium", title: `${label} has no follow-up message`,
                detail: "Most replies come after the first follow-up. Add at least one so people who accept but do not answer are not dropped.",
                evidence: { expected: { label: "Sales process", quote: "Follow up after the first message" }, actual: { label, text: "No follow-up messages written", href } }, fix: null,
            });
        }
        const wh = c.working_hours;
        if (!wh || (typeof wh === "object" && Object.keys(wh).length === 0)) {
            out.push({
                fingerprint: fingerprint("setup.hours", c.id), check_id: "setup.no_working_hours", area: "setup", severity: "low", title: `${label} has no working hours`,
                detail: "Without working hours it sends at any time of day. Set the days and hours your leads are awake.",
                evidence: { expected: { label: "A campaign should send in business hours", quote: "Working days and hours" }, actual: { label, text: "No working hours set", href } }, fix: null,
            });
        }
    }
    if (i.bot.inUse && i.bot.items.filter((k) => k.enabled).length === 0 && i.bot.sources === 0 && !i.docs.some((d) => d.jobs.includes("outreach_replies") || d.jobs.includes("booking"))) {
        out.push({
            fingerprint: fingerprint("setup.bot_knowledge"), check_id: "setup.bot_knowledge_empty", area: "setup", severity: "medium", title: "The reply bot has no knowledge to answer from",
            detail: "It will hand most questions to a person. Add FAQ answers, or tag an SOP for replies.",
            evidence: { expected: { label: "The bot answers from approved knowledge", quote: "FAQ, price items, objections or a tagged SOP" }, actual: { label: "Bot knowledge", text: "No enabled items, sources or tagged docs", href: "/bot" } }, fix: null,
        });
    }
    const p = i.profile;
    const sections: { id: string; label: string; empty: boolean; severity: Severity }[] = [
        { id: "company", label: "Company (what we do and sell)", empty: !p?.profile.what_we_do && !p?.profile.what_we_sell, severity: "medium" },
        { id: "segments", label: "Audience segments", empty: !p || p.segments.length === 0, severity: "medium" },
        { id: "voice", label: "Voice", empty: !p?.default_voice || !p.default_voice.voice_prompt, severity: "low" },
        { id: "red_lines", label: "Red lines", empty: !p || (p.profile.red_lines.forbidden_words.length + p.profile.red_lines.forbidden_claims.length + p.profile.red_lines.forbidden_topics.length === 0), severity: "low" },
        { id: "how_we_sell", label: "How we sell", empty: !p?.profile.how_we_sell, severity: "low" },
    ];
    for (const s of sections.filter((x) => x.empty)) {
        out.push({
            fingerprint: fingerprint("setup.profile", s.id), check_id: "setup.profile_section_empty", area: "setup", severity: s.severity, title: `Business profile: ${s.label} is empty`,
            detail: i.sopDocs.length > 0 ? "Every AI reads the profile. You have SOPs, so let the Brain fill it for you to review." : "Every AI reads the profile. Fill it in, or write an SOP and let the Brain fill it for you.",
            evidence: { expected: { label: "The profile is the one description every AI reads", quote: s.label }, actual: { label: "Business profile", text: "Empty", href: PROFILE_HREF } }, fix: null,
        });
    }
    const sopRoleDocs = i.docs.filter((d) => d.role && (SOP_ROLES as readonly string[]).includes(d.role));
    if (sopRoleDocs.length === 0) {
        out.push({
            fingerprint: fingerprint("setup.no_sop"), check_id: "setup.no_sop", area: "setup", severity: "medium", title: "No document is marked as an SOP",
            detail: "Write or import your SOP in Docs and give it a role. Then the Brain can fill the profile and check your setup against it.",
            evidence: { expected: { label: "The Brain reads documents with a role", quote: "SOP, playbook, policy, pricing, FAQ, ICP or brand voice" }, actual: { label: "Docs", text: `${i.docs.length} document${i.docs.length === 1 ? "" : "s"}, none with an SOP role`, href: "/docs" } }, fix: null,
        });
    }
    for (const d of sopRoleDocs.filter((x) => x.jobs.length === 0)) {
        out.push({
            fingerprint: fingerprint("setup.sop_no_job", d.id), check_id: "setup.sop_no_job", area: "setup", severity: "low", title: `"${clip(d.title, 60)}" is an SOP that no AI reads`,
            detail: "Choose which AI jobs may read it in the doc's AI use panel. Tag it for Pluto first; reply and booking jobs are your decision.",
            evidence: { expected: { label: "An SOP steers the AI jobs it is tagged for", quote: `Role: ${d.role}` }, actual: { label: `Doc "${clip(d.title, 60)}"`, text: "No AI job is tagged", href: `/docs/${d.id}` } }, fix: null,
        });
    }
    if (i.settingsChangedAt) {
        for (const d of sopRoleDocs) {
            if (!d.updated_at) continue;
            const age = now - Date.parse(d.updated_at);
            if (age > 180 * DAY && Date.parse(i.settingsChangedAt) > Date.parse(d.updated_at) + 30 * DAY) {
                out.push({
                    fingerprint: fingerprint("setup.stale_sop", d.id), check_id: "setup.stale_sop", area: "setup", severity: "low", title: `"${clip(d.title, 60)}" has not been updated in ${Math.floor(age / DAY)} days`,
                    detail: "Your settings changed since. Check that the SOP still describes how you work.",
                    evidence: { expected: { label: "An SOP should follow how you work", quote: `Last edited ${d.updated_at.slice(0, 10)}` }, actual: { label: "Settings", text: `Changed ${i.settingsChangedAt.slice(0, 10)}`, href: `/docs/${d.id}` } }, fix: null,
                });
            }
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// viii: coverage gaps
// ---------------------------------------------------------------------------

export function coverageGapsOf(i: Inputs): CoverageGap[] {
    const passages = [
        ...i.sopDocs.flatMap((d) => d.chunks.map((c) => ({ key: `${d.doc_id}:${c.chunk_index}`, text: c.text }))),
        ...i.bot.items.filter((k) => k.enabled).map((k) => ({ key: `item:${k.id}`, text: `${k.title}\n${k.body}` })),
    ];
    return rankCoverageGaps(i.questions, passages, { limit: 8 });
}

export function checkCoverage(i: Inputs, drafts: Map<string, { answer: string | null; quote: string | null }> = new Map()): FindingDraft[] {
    return coverageGapsOf(i).map((g) => {
        const fp = fingerprint("gap", [...new Set(fold(g.text).split(" ").filter((w) => w.length > 3))].sort().slice(0, 8).join("|"));
        const draft = drafts.get(g.text);
        const severity: Severity = g.count >= 5 ? "medium" : g.count >= 2 ? "low" : "info";
        return {
            fingerprint: fp, check_id: "coverage.gap", area: "coverage" as const, severity,
            title: `Leads ask "${clip(g.text, 90)}" and no SOP answers it`,
            detail: `Asked ${g.count} time${g.count === 1 ? "" : "s"} in the last 90 days (${g.sources.bot} in replies, ${g.sources.meeting} in meetings). ${draft?.answer ? "A draft answer is ready to review." : "Write an answer and add it to the bot's knowledge, or add it to your SOP."}`,
            evidence: {
                expected: { label: "What leads asked", quote: g.text },
                actual: { label: "What the SOPs and bot knowledge say", text: `No passage answers it (best match ${Math.round(g.best_score * 100)}%)`, href: "/docs" },
            },
            fix: { kind: "knowledge_item_create" as const, label: "Add as a draft FAQ", payload: { item_kind: "faq", title: clip(g.text, 300), body: draft?.answer ?? "", ...(draft?.quote ? { sop_quote: draft.quote } : {}) } },
        };
    });
}

export function runDeterministic(i: Inputs, now = Date.now(), answers: Map<string, { answer: string | null; quote: string | null }> = new Map()): FindingDraft[] {
    return [...checkRedLines(i), ...checkContent(i), ...checkAudience(i), ...checkBooking(i), ...checkCompleteness(i, now), ...checkCoverage(i, answers)];
}
export type { CampaignRow };
