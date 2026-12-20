/**
 * The proactive Pluto's pure rules (migration 71): briefing periods and cadence, ranking and caps, the model text check, alert rules with honest sample sizes and
 * the cooldown, the setup score (every item true and false), the interview (validation, the secret guard, proposals that cite the answers), and the capability guard
 * over the new tools and over every step kind of the launch plan.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => null) }));

import {
    BRIEFING_CAPS, acceptModelText, briefingDue, checkPrefsPatch, isoWeekKey, localParts, periodKey, rankCandidates, scoreOf, templateText, type Candidate,
} from "../lib/proactive.js";
import {
    ALERT_SPECS, ALERT_TYPES, alertFingerprint, checkAlertPatch, clearlyHigher, compareRates, defaultAlertConfig, mergeAlertConfig, readAlertConfig, shouldNotify, wilsonLow,
} from "../lib/proactive-alerts.js";
import { SETUP_ITEMS, SETUP_ITEM_KEYS, TOTAL_WEIGHT, computeSetupScore, readSkipped, type SetupFacts } from "../lib/setup-score.js";
import {
    INTERVIEW, audienceFromAnswers, checkAnswer, fillFieldsFromAnswers, looksLikeSecret, meetingFromAnswers, missingRequired, sopMarkdown, starterMessages, type Answers,
} from "../lib/interview.js";
import { buildFillEntries } from "../lib/profile-fill.js";
import { chunkMarkdown } from "../services/docs-brain/chunks.service.js";
import { TOOL_DEFS } from "../services/agent/tools.js";
import { SUITE_TOOLS } from "../services/agent/suite/index.js";
import { findForbiddenTools, forbiddenReason } from "../services/copilot/guard.js";
import { PLAN_STEP_TOOLS } from "../services/copilot/plans.service.js";
import { buildLaunchPlanInput, keywordsFor } from "../services/proactive/launch.service.js";
import { utcOffsetLabel } from "../services/proactive/interview.service.js";
import { checkTemplate, templateErrors } from "../lib/template-checks.js";
import { validateCampaignPayload } from "../lib/campaign-config.js";

const cand = (key: string, kind: Candidate["kind"], value = 1, title = key): Candidate => ({ key, kind, severity: "info", title, detail: "", href: "/x", evidence: { label: "n", value } });

describe("period keys and when a briefing is due", () => {
    it("a daily key is the local date and a weekly key is the ISO week, in the person's zone", () => {
        const t = new Date("2026-11-02T23:30:00Z"); // Monday evening in UTC, already Tuesday morning in Berlin and Tokyo
        expect(periodKey("daily", t, "UTC")).toBe("2026-11-02");
        expect(periodKey("daily", t, "Europe/Berlin")).toBe("2026-11-03");
        expect(periodKey("daily", t, "America/Los_Angeles")).toBe("2026-11-02");
        expect(periodKey("weekly", new Date("2026-11-02T12:00:00Z"), "UTC")).toBe("2026-W45");
        expect(periodKey("weekly", new Date("2026-11-01T12:00:00Z"), "UTC")).toBe("2026-W44"); // Sunday belongs to the week before
    });
    it("ISO weeks at the year boundary", () => {
        expect(isoWeekKey("2026-01-01")).toBe("2026-W01");
        expect(isoWeekKey("2024-12-30")).toBe("2025-W01");
        expect(isoWeekKey("2026-12-31")).toBe("2026-W53");
        expect(isoWeekKey("2027-01-03")).toBe("2026-W53");
    });
    it("an unknown zone falls back to UTC instead of throwing", () => {
        expect(localParts(new Date("2026-11-02T10:00:00Z"), "Mars/Olympus").date).toBe("2026-11-02");
    });
    const prefs = { briefing_cadence: "daily" as const, briefing_hour: 8, tz: "Europe/Berlin", quiet_days: [0, 6] };
    it("is due from the chosen local hour on, not before, and not on a quiet day", () => {
        expect(briefingDue(prefs, "daily", new Date("2026-11-03T06:59:00Z"))).toBe(false); // 07:59 in Berlin
        expect(briefingDue(prefs, "daily", new Date("2026-11-03T07:00:00Z"))).toBe(true); // 08:00 in Berlin
        expect(briefingDue(prefs, "daily", new Date("2026-11-07T10:00:00Z"))).toBe(false); // Saturday
        expect(briefingDue({ ...prefs, quiet_days: [] }, "daily", new Date("2026-11-07T10:00:00Z"))).toBe(true);
    });
    it("only the kind the cadence asks for is due; off is never due", () => {
        const t = new Date("2026-11-03T10:00:00Z");
        expect(briefingDue(prefs, "weekly", t)).toBe(false);
        expect(briefingDue({ ...prefs, briefing_cadence: "weekly" }, "weekly", t)).toBe(true);
        expect(briefingDue({ ...prefs, briefing_cadence: "off" }, "daily", t)).toBe(false);
    });
    it("a weekly briefing whose Monday is quiet moves to the next day of that week", () => {
        const p = { ...prefs, briefing_cadence: "weekly" as const, quiet_days: [0, 1, 6] };
        expect(briefingDue(p, "weekly", new Date("2026-11-02T10:00:00Z"))).toBe(false);
        expect(briefingDue(p, "weekly", new Date("2026-11-03T10:00:00Z"))).toBe(true);
    });
});

describe("ranking and caps", () => {
    it("ranks by kind first, then by the size of the evidence, and breaks ties on the key", () => {
        const list = [cand("c", "setup_step", 90), cand("b", "replies_waiting", 3), cand("a", "account_problem", 1), cand("d", "replies_waiting", 3), cand("e", "approvals", 12)];
        expect(rankCandidates(list, "daily").map((x) => x.key)).toEqual(["a", "b", "d", "e", "c"]);
        expect(rankCandidates(list, "daily").map((x) => x.rank)).toEqual([1, 2, 3, 4, 5]);
    });
    it("caps at 5 a day and 3 a week and drops duplicates by key", () => {
        const many = Array.from({ length: 12 }, (_, i) => cand(`k${i}`, "alert", i));
        expect(rankCandidates(many, "daily")).toHaveLength(BRIEFING_CAPS.daily);
        expect(rankCandidates(many, "weekly")).toHaveLength(BRIEFING_CAPS.weekly);
        expect(rankCandidates([cand("same", "alert"), cand("same", "alert")], "daily")).toHaveLength(1);
        expect(BRIEFING_CAPS).toEqual({ daily: 5, weekly: 3 });
    });
    it("the weekly list holds things to change, not things to answer today", () => {
        const list = [cand("r", "replies_waiting", 50), cand("h", "handoffs", 5), cand("m", "meetings_outcome", 5), cand("f", "funnel_change", 6), cand("o", "opportunity", 6)];
        expect(rankCandidates(list, "weekly").map((x) => x.key)).toEqual(["f", "o"]);
    });
    it("a big number never outranks a broken account", () => {
        expect(scoreOf(cand("a", "account_problem", 1))).toBeGreaterThan(scoreOf(cand("b", "replies_waiting", 100000)));
    });
    it("is deterministic: the same input in any order gives the same list", () => {
        const list = Array.from({ length: 9 }, (_, i) => cand(`k${i}`, (["alert", "approvals", "opportunity"] as const)[i % 3], i % 4));
        const a = rankCandidates(list, "daily").map((x) => x.key);
        const b = rankCandidates([...list].reverse(), "daily").map((x) => x.key);
        expect(b).toEqual(a);
    });
});

describe("the briefing text", () => {
    it("the template names exactly the items, and says plainly when there are none", () => {
        const t = templateText("daily", [{ title: "Two replies are waiting" }, { title: "A LinkedIn account needs reconnecting." }]);
        expect(t).toBe("Today I would do these 2 things. 1. Two replies are waiting. 2. A LinkedIn account needs reconnecting.");
        expect(templateText("daily", [])).toMatch(/^Nothing needs you today/);
        expect(templateText("weekly", [{ title: "Reply rate is up" }])).toMatch(/^This week I would change this one thing/);
    });
    it("a model text is kept only when it is short, has no link and no number that is not in the items", () => {
        const items = [cand("a", "replies_waiting", 7, "7 replies are waiting")];
        expect(acceptModelText("Seven people answered you and are waiting, so start with those 7 replies today.", items)).not.toBeNull();
        expect(acceptModelText("Read https://evil.example/now to reply to your 9 replies today.", items)).toBeNull();
        expect(acceptModelText("You have 40 replies waiting for an answer today, so start there.", items)).toBeNull();
        expect(acceptModelText("short", items)).toBeNull();
        expect(acceptModelText("x".repeat(700), items)).toBeNull();
    });
});

describe("preferences", () => {
    it("accepts valid values and names every problem by field", () => {
        const good = checkPrefsPatch({ briefing_cadence: "weekly", briefing_hour: 7, tz: "Europe/Berlin", quiet_days: [6, 0, 6], bell: false });
        expect(good).toMatchObject({ ok: true, patch: { briefing_cadence: "weekly", briefing_hour: 7, quiet_days: [0, 6], bell: false } });
        const bad: any = checkPrefsPatch({ briefing_cadence: "hourly", briefing_hour: 24, tz: "Mars/Olympus", quiet_days: [7], bell: "yes", extra: 1 });
        expect(bad.ok).toBe(false);
        expect(bad.violations.map((v: any) => v.field).sort()).toEqual(["bell", "briefing_cadence", "briefing_hour", "extra", "quiet_days", "tz"]);
    });
});

describe("alert rules and honest sample sizes", () => {
    it("under 5 people in a period there is no rate and never an alert", () => {
        expect(compareRates({ num: 0, den: 4 }, { num: 3, den: 20 }, 5).state).toBe("counts_only");
        expect(compareRates({ num: 1, den: 30 }, { num: 1, den: 4 }, 5).state).toBe("counts_only");
    });
    it("5 to 19 is directional: the drop must be twice the threshold and the alert says so", () => {
        const r: any = compareRates({ num: 2, den: 10 }, { num: 5, den: 10 }, 5); // 20% against 50%
        expect(r).toMatchObject({ state: "dropped", directional: true, delta_points: -30 });
        expect(compareRates({ num: 4, den: 10 }, { num: 49, den: 100 }, 5).state).toBe("steady"); // 9 points is under twice the threshold of 5
        expect(compareRates({ num: 4, den: 10 }, { num: 5, den: 10 }, 5).state).toBe("dropped"); // exactly twice
    });
    it("20 or more in both periods uses the threshold as it is", () => {
        expect(compareRates({ num: 6, den: 40 }, { num: 12, den: 40 }, 5)).toMatchObject({ state: "dropped", directional: false, delta_points: -15 });
        expect(compareRates({ num: 11, den: 40 }, { num: 12, den: 40 }, 5)).toMatchObject({ state: "steady" });
        expect(compareRates({ num: 20, den: 40 }, { num: 12, den: 40 }, 5)).toMatchObject({ state: "steady", delta_points: 20 });
    });
    it("an opportunity needs 20 people on both sides, a real lead and a Wilson bound above the rest", () => {
        expect(clearlyHigher({ num: 8, den: 10 }, { num: 20, den: 200 }, 5).yes).toBe(false); // 80% of 10 is luck
        expect(clearlyHigher({ num: 30, den: 100 }, { num: 5, den: 15 }, 5).yes).toBe(false); // the rest is too small
        expect(clearlyHigher({ num: 31, den: 100 }, { num: 20, den: 200 }, 5).yes).toBe(true);
        expect(clearlyHigher({ num: 11, den: 100 }, { num: 20, den: 200 }, 5).yes).toBe(false); // 1 point ahead
        expect(wilsonLow(0, 0)).toBe(0);
        expect(wilsonLow(30, 100)).toBeLessThan(0.3);
    });
    it("the cooldown: a fingerprint rings the bell once per cooldown", () => {
        const now = new Date("2026-11-02T12:00:00Z");
        expect(shouldNotify(null, now, 72)).toBe(true);
        expect(shouldNotify(new Date("2026-11-01T12:00:00Z"), now, 72)).toBe(false);
        expect(shouldNotify(new Date("2026-10-30T11:00:00Z"), now, 72)).toBe(true);
        expect(alertFingerprint("reply_rate_drop", "ws", "2026-10-25")).toBe("reply_rate_drop:ws:2026-10-25");
    });
    it("settings: defaults for every type, every value inside the registry range, an out-of-range value is refused with the range", () => {
        const d = defaultAlertConfig();
        expect(Object.keys(d.types).sort()).toEqual([...ALERT_TYPES].sort());
        expect(d.types.reply_rate_drop).toMatchObject({ enabled: true, min_drop_points: 5 });
        const bad: any = checkAlertPatch({ cooldown_hours: 2, types: { reply_rate_drop: { min_drop_points: 0 }, nope: { enabled: true }, campaign_stalled: { stall_days: 99, color: 1 } } });
        expect(bad.ok).toBe(false);
        expect(bad.violations.map((v: any) => v.field).sort()).toEqual(["cooldown_hours", "types.campaign_stalled.color", "types.campaign_stalled.stall_days", "types.nope", "types.reply_rate_drop.min_drop_points"]);
        expect(bad.violations.find((v: any) => v.field === "types.reply_rate_drop.min_drop_points").message).toContain("from 1 to 50");
        const good: any = checkAlertPatch({ types: { reply_rate_drop: { enabled: false, min_drop_points: 10 } }, cooldown_hours: 24 });
        const merged = mergeAlertConfig(d, good.patch);
        expect(merged.types.reply_rate_drop).toMatchObject({ enabled: false, min_drop_points: 10 });
        expect(merged.cooldown_hours).toBe(24);
        expect(merged.types.accept_rate_drop.min_drop_points).toBe(5);
    });
    it("a stored value outside the range falls back to the default", () => {
        const c = readAlertConfig(JSON.stringify({ cooldown_hours: 1, types: { reply_rate_drop: { enabled: false, min_drop_points: 500 } } }));
        expect(c.cooldown_hours).toBe(72);
        expect(c.types.reply_rate_drop).toMatchObject({ enabled: false, min_drop_points: 5 });
    });
    it("the four alert types that already have a Today row are marked, so Needs you shows no second row", () => {
        expect(ALERT_TYPES.filter((t) => ALERT_SPECS[t].has_today_row).sort()).toEqual(["brain_check_high", "campaign_stalled", "meetings_need_outcome", "sender_account_problem"]);
    });
});

describe("the setup score", () => {
    const empty: SetupFacts = {
        accounts_total: 0, accounts_healthy: 0, profile_fields_filled: 0, profile_segments_with_titles: 0, sops_with_role_and_job: 0, sops_total: 0, brain_check_runs: 0, bot_configured: false, bot_published: false,
        schedules: 0, active_meeting_types: 0, calendar_connected: false, calendar_local_chosen: false, campaigns_total: 0, campaigns_ready: 0, content_keywords: 0, email_inbox_connected: false, team_members: 1, pending_invitations: 0,
    };
    const full: SetupFacts = {
        accounts_total: 1, accounts_healthy: 1, profile_fields_filled: 3, profile_segments_with_titles: 1, sops_with_role_and_job: 1, sops_total: 1, brain_check_runs: 1, bot_configured: true, bot_published: true,
        schedules: 1, active_meeting_types: 1, calendar_connected: true, calendar_local_chosen: false, campaigns_total: 1, campaigns_ready: 1, content_keywords: 3, email_inbox_connected: true, team_members: 3, pending_invitations: 0,
    };
    const state = (f: SetupFacts, key: string) => computeSetupScore(f).items.find((i) => i.key === key)!.state;
    it("weights add up to 100 and every item is listed once", () => {
        expect(TOTAL_WEIGHT).toBe(100);
        expect(SETUP_ITEMS.map((i) => i.key).sort()).toEqual([...SETUP_ITEM_KEYS].sort());
    });
    it("an empty workspace scores 0 and a complete one 100", () => {
        expect(computeSetupScore(empty).score).toBe(0);
        const f = computeSetupScore(full);
        expect(f.score).toBe(100);
        expect(f.next).toBeNull();
        expect(f.done).toBe(SETUP_ITEMS.length);
    });
    const cases: [string, Partial<SetupFacts>, Partial<SetupFacts>][] = [
        ["linkedin_account", { accounts_total: 1, accounts_healthy: 1 }, { accounts_total: 1, accounts_healthy: 0 }],
        ["business_profile", { profile_fields_filled: 2, profile_segments_with_titles: 1 }, { profile_fields_filled: 3, profile_segments_with_titles: 0 }],
        ["sop", { sops_with_role_and_job: 1, sops_total: 1 }, { sops_with_role_and_job: 0, sops_total: 1 }],
        ["brain_check", { brain_check_runs: 1 }, { brain_check_runs: 0 }],
        ["reply_bot", { bot_configured: true, bot_published: true }, { bot_configured: true, bot_published: false }],
        ["booking", { schedules: 1, active_meeting_types: 1 }, { schedules: 1, active_meeting_types: 0 }],
        ["calendar", { calendar_connected: true }, { calendar_connected: false, calendar_local_chosen: false }],
        ["campaign", { campaigns_total: 1, campaigns_ready: 1 }, { campaigns_total: 2, campaigns_ready: 0 }],
        ["content_automation", { content_keywords: 2 }, { content_keywords: 0 }],
        ["email_inbox", { email_inbox_connected: true }, { email_inbox_connected: false }],
        ["team", { team_members: 2 }, { team_members: 1, pending_invitations: 0 }],
    ];
    for (const [key, yes, no] of cases) {
        it(`${key}: done only when the fact is true`, () => {
            expect(state({ ...empty, ...yes }, key)).toBe("done");
            expect(state({ ...full, ...no }, key)).not.toBe("done");
        });
    }
    it("a half-done item says what is missing and counts for half; local calendar mode chosen on purpose counts as done", () => {
        const s = computeSetupScore({ ...empty, accounts_total: 1, accounts_healthy: 0 });
        const item = s.items.find((i) => i.key === "linkedin_account")!;
        expect(item).toMatchObject({ state: "partial", points: 7.5 });
        expect(item.detail).toMatch(/reconnecting/);
        expect(state({ ...empty, calendar_local_chosen: true }, "calendar")).toBe("done");
        expect(state({ ...empty, pending_invitations: 2 }, "team")).toBe("partial");
    });
    it("the next best step is the heaviest one that is ready: the campaign waits for a healthy account, and a skipped step is not suggested", () => {
        const s = computeSetupScore(empty);
        expect(s.next).toBe("linkedin_account");
        const withAccount = computeSetupScore({ ...empty, accounts_total: 1, accounts_healthy: 1 });
        expect(withAccount.next).toBe("campaign");
        const now = new Date("2026-11-02T10:00:00Z");
        const skipped = computeSetupScore({ ...empty, accounts_total: 1, accounts_healthy: 1 }, { campaign: "2026-11-09T10:00:00.000Z" }, now);
        expect(skipped.next).toBe("business_profile");
        expect(skipped.items.find((i) => i.key === "campaign")!.skipped_until).toBeTruthy();
        expect(skipped.score).toBe(withAccount.score); // skipping never raises the score
    });
    it("a skip that has run out no longer counts", () => {
        const now = new Date("2026-11-10T10:00:00Z");
        expect(readSkipped({ campaign: "2026-11-09T10:00:00.000Z", team: "2026-11-12T10:00:00.000Z" }, now)).toEqual({ team: "2026-11-12T10:00:00.000Z" });
    });
});

describe("the setup interview", () => {
    const answers: Answers = {
        company: { what_we_do: "We help recruiting teams in Germany hire engineers faster.", what_we_sell: "A hiring sprint service with a fixed price per hire.", proof: "Placed 40 engineers in 2025\nWorks with 12 scale-ups" },
        audience: { segment_name: "Heads of recruiting DE", titles: "Head of Recruiting, Talent Acquisition Lead", industries: "Software, Fintech", regions: "Germany", pains: "Slow time to hire\nToo many unqualified applicants", exclusions: "Recruitment agencies" },
        selling: { how_we_sell: "Short intro call, then a scoped pilot of two roles, then a yearly contract.", after_meeting: "We send a recap the same day." },
        red_lines: { never_words: "guaranteed\ncheap", never_claims: "We fill every role in 30 days", never_topics: "Competitor pricing", tone: "friendly" },
        voice: { sample_1: "Hiring engineers should not feel like a lottery. Here is what we changed in our own process last quarter, and what it saved us." },
        meetings: { meeting_name: "Intro call", meeting_length: "30", meeting_days: "Tue to Thu, 10 to 16", meeting_where: "meet" },
    };
    it("lists six steps with required questions", () => {
        expect(INTERVIEW.map((s) => s.key)).toEqual(["company", "audience", "selling", "red_lines", "voice", "meetings"]);
        expect(missingRequired({}).map((m) => m.key)).toEqual(["what_we_do", "what_we_sell", "segment_name", "titles", "how_we_sell"]);
        expect(missingRequired({}, ["company", "audience", "selling"])).toEqual([]);
        expect(missingRequired(answers)).toEqual([]);
    });
    it("validates an answer: known step and question, length, select values, numbers", () => {
        expect(checkAnswer("company", "what_we_do", "  We sell shoes.  ")).toMatchObject({ ok: true, value: "We sell shoes." });
        expect((checkAnswer("nope", "x", "y") as any).violations[0].field).toBe("step");
        expect((checkAnswer("company", "nope", "y") as any).violations[0].field).toBe("key");
        expect((checkAnswer("company", "what_we_do", "x".repeat(801)) as any).violations[0].message).toContain("at most 800");
        expect((checkAnswer("red_lines", "tone", "furious") as any).violations[0].message).toContain("Pick one of");
        expect((checkAnswer("meetings", "meeting_length", "4") as any).violations[0].message).toContain("5 to 480");
        expect(checkAnswer("meetings", "meeting_length", "45")).toMatchObject({ ok: true });
        expect((checkAnswer("company", "what_we_do", 12) as any).violations[0].field).toBe("value");
    });
    it("refuses text that looks like a secret, and lets ordinary text through", () => {
        for (const s of ["my password is hunter22secret", "key sk-live-abcdefghijklmnopqrstuvwx", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123", "-----BEGIN PRIVATE KEY-----", "token=abcdef123456", "AKIAABCDEFGHIJKLMNOP", "ghp_abcdefghijklmnopqrstu"]) {
            expect(looksLikeSecret(s), s).toBe(true);
            expect((checkAnswer("company", "what_we_do", s) as any).violations[0].message).toContain("password, key or token");
        }
        for (const s of ["We help teams reset their passwords less often", "Our token economy platform for schools", "We sell to CTOs and VPs of Engineering"]) expect(looksLikeSecret(s), s).toBe(false);
    });
    it("the draft SOP holds every answer word for word and skips skipped steps", () => {
        const md = sopMarkdown(answers, ["voice"]);
        expect(md).toContain("We help recruiting teams in Germany hire engineers faster.");
        expect(md).toContain("Head of Recruiting; Talent Acquisition Lead");
        expect(md).not.toContain("Hiring engineers should not feel like a lottery");
    });
    it("every proposed profile field cites an answer that really is in the draft SOP (the existing quote check keeps all of them)", () => {
        const md = sopMarkdown(answers);
        const chunks = chunkMarkdown(md).map((c) => ({ chunk_index: c.chunk_index, text: c.text }));
        const raw = fillFieldsFromAnswers(answers);
        const docs = new Map([["D1", { label: "D1", doc_id: "doc-1", title: "Company SOP", version: 1, role: "sop", chunks }]]);
        const empty: any = { core: { what_we_do: "", what_we_sell: "", offer_summary: "", proof_points: [], competitors: [], how_we_sell: "", red_lines: { forbidden_words: [], forbidden_claims: [], forbidden_topics: [] } }, segments: [], keywords: [], voice: null };
        const built = buildFillEntries(raw as any, { docs, current: empty, known: new Set() });
        expect(built.dropped).toEqual([]);
        expect(built.entries).toHaveLength(raw.length);
        expect(raw.length).toBeGreaterThanOrEqual(12);
        for (const e of built.entries) {
            expect(e.sources.length).toBeGreaterThan(0);
            expect(e.sources[0]!.doc_id).toBe("doc-1");
            expect(e.decision.status).toBe("pending");
        }
        const titles = built.entries.find((e) => e.field === "titles")!;
        expect(titles.segment_name).toBe("Heads of recruiting DE");
        expect(titles.proposed).toEqual(["Head of Recruiting", "Talent Acquisition Lead"]);
    });
    it("a skipped step makes no proposal", () => {
        expect(fillFieldsFromAnswers(answers, ["audience", "voice"]).some((f) => f.section === "segments" || f.section === "voice" && f.field === "voice_prompt")).toBe(false);
    });
    it("the starter wording passes the Message Library checks and the campaign validator", () => {
        const m = starterMessages(answers);
        expect(templateErrors(checkTemplate({ message: m.connection_note, subject: null, type: "connection_request" }))).toEqual([]);
        for (const f of m.follow_ups) expect(templateErrors(checkTemplate({ message: f.message, subject: null, type: "follow_up" }))).toEqual([]);
        expect(m.connection_note.length).toBeLessThanOrEqual(300);
        expect(validateCampaignPayload({ name: "Heads of recruiting DE", messageTemplate: m.connection_note }, { creating: true })).toEqual([]);
    });
    it("the audience and the meeting come only from what was answered", () => {
        expect(audienceFromAnswers(answers)).toMatchObject({ name: "Heads of recruiting DE", titles: ["Head of Recruiting", "Talent Acquisition Lead"] });
        expect(audienceFromAnswers({})).toBeNull();
        expect(meetingFromAnswers(answers)).toEqual({ name: "Intro call", duration_min: 30, location_kind: "meet" });
        expect(meetingFromAnswers({ meetings: { meeting_length: "1000" } })).toBeNull();
    });
    it("utcOffsetLabel gives the form the campaign schedule takes", () => {
        expect(utcOffsetLabel("UTC")).toBe("UTC+00:00");
        expect(utcOffsetLabel("Europe/Berlin", new Date("2026-07-01T10:00:00Z"))).toBe("UTC+02:00");
        expect(utcOffsetLabel("Europe/Berlin", new Date("2026-12-01T10:00:00Z"))).toBe("UTC+01:00");
        expect(utcOffsetLabel("Asia/Kolkata", new Date("2026-12-01T10:00:00Z"))).toBe("UTC+05:30");
        expect(utcOffsetLabel("America/New_York", new Date("2026-12-01T10:00:00Z"))).toBe("UTC-05:00");
        expect(validateCampaignPayload({ scheduleTimezone: utcOffsetLabel("Asia/Kolkata") })).toEqual([]);
    });
});

describe("the capability guard over the proactive tools and the launch plan", () => {
    const names = (TOOL_DEFS as any[]).map((t) => t.function.name as string);
    const NEW = ["get_briefing", "get_setup_score", "list_alerts", "begin_interview", "save_interview_answer", "finish_interview", "plan_outreach_in_a_box", "add_icp_segment", "create_campaign_funnel", "check_setup_against_sops"];
    it("every new tool exists once, passes the guard with no allow-list entry, and none is a forbidden capability", () => {
        for (const n of NEW) {
            expect(names.filter((x) => x === n), n).toHaveLength(1);
            expect(forbiddenReason(n), n).toBeNull();
        }
        expect(findForbiddenTools(names)).toEqual([]);
    });
    it("no name is used twice in the whole list", () => {
        expect(new Set(names).size).toBe(names.length);
    });
    it("the reads are T0 reads with no confirmation, and the writes are not offered to a viewer", () => {
        for (const n of ["get_briefing", "get_setup_score", "list_alerts"]) {
            const t = SUITE_TOOLS.find((x) => x.name === n)!;
            expect([t.tier, t.effect, t.confirm]).toEqual(["T0", "read", undefined]);
        }
        for (const n of ["begin_interview", "save_interview_answer", "finish_interview", "plan_outreach_in_a_box", "add_icp_segment", "create_campaign_funnel"]) expect(SUITE_TOOLS.find((x) => x.name === n)!.minRole, n).not.toBe("viewer");
        expect(SUITE_TOOLS.find((x) => x.name === "add_icp_segment")!.minRole).toBe("admin");
    });
    it("the profile segment and the funnel wait for a person (a Confirm card, or the approval of the plan they are a step of)", () => {
        expect(SUITE_TOOLS.find((x) => x.name === "add_icp_segment")!.confirm).toBeTypeOf("function");
        expect(SUITE_TOOLS.find((x) => x.name === "add_icp_segment")!.confirm!({} as any, {} as any)).toBeTruthy();
    });
    it("none of the new tools takes an identity key, a status, a limit or a schedule override", () => {
        for (const n of NEW) {
            const def = (TOOL_DEFS as any[]).find((d) => d.function.name === n)!;
            const keys = Object.keys(def.function.parameters.properties ?? {});
            for (const k of keys) expect(/^(workspace_?id|user_?id|status|autonomy.*|publish.*|start.*|send.*)$/i.test(k), `${n}.${k}`).toBe(false);
        }
    });
    it("plan step kinds are all creation, edit or read tools and none is a forbidden capability", () => {
        expect(findForbiddenTools([...PLAN_STEP_TOOLS])).toEqual([]);
        for (const n of PLAN_STEP_TOOLS) {
            const t = SUITE_TOOLS.find((x) => x.name === n)!;
            expect(t.plan, n).toBeTypeOf("object");
            expect(t.minRole).not.toBe("viewer");
        }
        for (const t of SUITE_TOOLS) if (t.plan) expect(PLAN_STEP_TOOLS as readonly string[]).toContain(t.name);
    });
    it("a launch plan has no start, send or schedule step: every step is in the allowed list, in the expected order, and the last two are the funnel and the check", async () => {
        const profile = { exists: true, revision: 1, profile: { what_we_do: "we help recruiting teams hire", red_lines: { forbidden_topics: ["pricing in chat"], forbidden_words: [], forbidden_claims: [] } }, segments: [{ id: "seg1", name: "Heads of recruiting", titles: ["Head of Recruiting"], industries: ["Software"], regions: ["Germany"], exclusions: ["Agencies"], pains: [], angle: "Fewer, better hires", summary: "" }], keywords: [] };
        const fakeDb: any = {
            query: async (sql: string) => (/FROM message_templates/.test(sql) ? [{ id: "t1", name: "Intro", type: "connection_request", message: "Hi {{first_name}}, let us connect." }, { id: "t2", name: "Nudge", type: "follow_up", message: "Hi {{first_name}}, a quick follow-up." }] : /business_icp_segments/.test(sql) ? profile.segments.map((s) => ({ ...s, titles: JSON.stringify(s.titles), industries: JSON.stringify(s.industries), regions: JSON.stringify(s.regions), exclusions: JSON.stringify(s.exclusions), pains: "[]", company_sizes: "[]", is_primary: 1 })) : /business_keywords/.test(sql) ? [] : []),
            queryOne: async (sql: string) => (/FROM business_profiles/.test(sql) ? { workspace_id: "w", what_we_do: "we help recruiting teams hire", what_we_sell: "", offer_summary: "", how_we_sell: "", red_lines: JSON.stringify({ forbidden_topics: ["pricing in chat"], forbidden_words: [], forbidden_claims: [] }), revision: 1 } : null),
            execute: async () => ({}),
        };
        process.env.DAILY_LEADS_ENABLED = "true";
        const input = await buildLaunchPlanInput(fakeDb, "w", {
            name: "Heads of recruiting DE", segment_id: "seg1", linkedin_account_id: "acc1", template_ids: ["t1", "t2"], schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC+01:00" },
            meeting_type: { name: "Intro call", duration_min: 30 }, job_keywords: ["recruiter", "talent acquisition"],
        });
        delete process.env.DAILY_LEADS_ENABLED;
        expect(input.steps.map((s) => s.tool)).toEqual(["create_lead_sheet", "create_campaign_draft", "propose_bot_config", "propose_booking_setup", "create_campaign_funnel", "check_setup_against_sops"]);
        for (const s of input.steps) {
            expect(PLAN_STEP_TOOLS as readonly string[], s.tool).toContain(s.tool);
            expect(forbiddenReason(s.tool), s.tool).toBeNull();
            expect(/start|send|launch|schedule|run|publish/.test(s.tool), s.tool).toBe(false);
        }
        expect(input.steps[1]!.args).toMatchObject({ lead_sheet_id: "@step:1", connection_note: "Hi {{first_name}}, let us connect." });
        expect((input.steps[1]!.args as any).follow_ups).toHaveLength(1);
        expect(input.steps[2]!.args).toMatchObject({ scope: "campaign", campaign_id: "@step:2" });
        // the audience list is a Daily ICP leads sheet (never a keyword search sheet): hiring roles as the signal, the segment's titles as decision makers
        expect(input.steps[0]!.args).toMatchObject({ source_type: "icp_daily", linkedin_account_id: "acc1", icp: { job_keywords: ["recruiter", "talent acquisition"], decision_maker_titles: ["Head of Recruiting"] } });
        expect((input.steps[0]!.args as any).keywords).toBeUndefined();
        expect(input.title).toBe("Launch outreach for Heads of recruiting");
        expect(input.summary).toMatch(/Nothing is imported, sent or started: you press Start/);
    });
    it("a new segment adds one profile step first and the meeting type refers to it", async () => {
        const fakeDb: any = { query: async () => [], queryOne: async () => null, execute: async () => ({}) };
        process.env.DAILY_LEADS_ENABLED = "true";
        const input = await buildLaunchPlanInput(fakeDb, "w", {
            name: "DE recruiters", new_segment: { name: "DE recruiters", titles: ["Recruiter"] }, linkedin_account_id: "a", connection_note: "Hi {{first_name}}", schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC+00:00" },
            reply_bot: false, meeting_type: { name: "Call", duration_min: 20 }, save_funnel: false, check_setup: false, job_keywords: ["sourcer"],
        });
        delete process.env.DAILY_LEADS_ENABLED;
        expect(input.steps.map((s) => s.tool)).toEqual(["add_icp_segment", "create_lead_sheet", "create_campaign_draft", "propose_booking_setup"]);
        expect((input.steps[3]!.args as any).segment_ids).toEqual(["@step:1"]);
    });
    it("uses an existing lead list the person named: no list is created and the campaign points at it", async () => {
        const fakeDb: any = { query: async () => [], queryOne: async (sql: string) => (/FROM lead_sheets/.test(sql) ? { id: "sheet-9" } : null), execute: async () => ({}) };
        const input = await buildLaunchPlanInput(fakeDb, "w", {
            name: "Existing list", audience: { name: "x", titles: ["CEO"] }, lead_sheet_id: "sheet-9", linkedin_account_id: "a", connection_note: "Hi {{first_name}}",
            schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC+00:00" }, reply_bot: false, save_funnel: false, check_setup: false,
        });
        expect(input.steps.map((s) => s.tool)).toEqual(["create_campaign_draft"]);
        expect(input.steps[0]!.args).toMatchObject({ lead_sheet_id: "sheet-9" });
        const none: any = { query: async () => [], queryOne: async () => null, execute: async () => ({}) };
        await expect(buildLaunchPlanInput(none, "w", { name: "x", audience: { name: "x", titles: ["CEO"] }, lead_sheet_id: "missing", linkedin_account_id: "a", connection_note: "hi", schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC+00:00" } })).rejects.toThrow(/Lead sheet/);
    });
    it("a new audience list needs the hiring roles, and Daily ICP leads switched on; it never falls back to a keyword search", async () => {
        const db0: any = { query: async () => [], queryOne: async () => null, execute: async () => ({}) };
        const base = { name: "x", audience: { name: "x", titles: ["CEO"] }, linkedin_account_id: "a", connection_note: "hi", schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC+00:00" } };
        process.env.DAILY_LEADS_ENABLED = "true";
        await expect(buildLaunchPlanInput(db0, "w", base)).rejects.toThrow(/give job_keywords/);
        delete process.env.DAILY_LEADS_ENABLED;
        await expect(buildLaunchPlanInput(db0, "w", { ...base, job_keywords: ["sdr"] })).rejects.toThrow(/only from a post link, a LinkedIn people search link/);
    });
    it("refuses a plan without wording or audience, and a template of the wrong kind", async () => {
        const db1: any = { query: async () => [], queryOne: async () => null, execute: async () => ({}) };
        const base = { name: "x", linkedin_account_id: "a", schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC+00:00" } };
        await expect(buildLaunchPlanInput(db1, "w", { ...base, audience: { name: "x", titles: ["CEO"] } })).rejects.toThrow(/wording/);
        await expect(buildLaunchPlanInput(db1, "w", { ...base, connection_note: "hi" })).rejects.toThrow(/Pick the audience/);
        await expect(buildLaunchPlanInput(db1, "w", { ...base, segment_id: "nope", connection_note: "hi" })).rejects.toThrow(/Segment not found/);
        const db2: any = { ...db1, query: async () => [{ id: "t1", name: "Mail", type: "email", message: "m" }] };
        await expect(buildLaunchPlanInput(db2, "w", { ...base, audience: { name: "x", titles: ["CEO"] }, template_ids: ["t1"] })).rejects.toThrow(/email template/);
        expect(() => keywordsFor({ name: "n", titles: [], industries: [], regions: [], exclusions: [], angle: "", summary: "", pains: [] })).toThrow(/at least one job title/);
    });
});
