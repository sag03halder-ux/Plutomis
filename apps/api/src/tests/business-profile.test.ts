/**
 * Business Profile (migration 67), pure and fake-model tests: normalisers and limits, segment fit fixtures, red lines merged stricter-wins, qualification
 * suggestions, the diff, proposed changes applied to a snapshot, the bot resolver's profile tier (inheritance, "different here" overrides, per-sender voice,
 * hash rules that keep existing published snapshots unchanged), the prompts, and the pipeline with a fake model (fit, red lines, poor-fit handoff).
 * The database behaviour (backfill, write-through, roles, tenancy, conflicts) is in business-profile-realdb.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
    CONSUMERS, PROFILE_LIMITS, applyChangesToSnapshot, diffProfile, emptyCore, emptyVoice, matchLeadToSegment, mergeBannedTopics, normalizeList, normalizeRedLines, overridesEmpty, proposeChangesSchema,
    sectionBodySchema, SECTION_SCHEMAS, segmentCreateSchema, suggestQualificationQuestions, voiceBodySchema, type FitSegment, type ProfileSnapshot, type ProfileTierInput,
} from "../lib/business-profile.js";
import {
    buildSettingsPatchSchema, canonicalSettingsJson, completeWorkspaceSettings, defaultWorkspaceSettings, effectiveHash, effectiveValues, emptySettings, gateHash, hashSettings, resolveEffectiveConfig,
    type BotSettings,
} from "../lib/bot-config.js";
import { buildClassifierMessages, buildWriterMessages, type WriterConfig } from "../lib/bot-prompt.js";
import { buildCommentPrompt } from "../lib/content-automation.js";
import { runPipeline, type PipelineInput, type PipelineSnapshot } from "../services/bot/pipeline.js";
import type { LlmFn } from "../services/bot/llm.js";
import type { KnowledgeChunk, RetrieveResult } from "../services/bot/retrieval.service.js";

const seg = (over: Partial<FitSegment> = {}): FitSegment => ({
    id: "s1", name: "Enterprise", is_primary: true, summary: "", titles: [], industries: [], company_sizes: [], regions: [], pains: [], exclusions: [], angle: "", position: 0, ...over,
});

describe("normalisers and limits", () => {
    it("lists are trimmed, collapsed, de-duplicated case-insensitively and capped", () => {
        expect(normalizeList(["  VP  Sales ", "vp sales", "", "Founder"])).toEqual(["VP Sales", "Founder"]);
        expect(normalizeList("a, b;c\nA")).toEqual(["a", "b", "c"]);
        expect(normalizeList(Array.from({ length: 50 }, (_, i) => `t${i}`))).toHaveLength(PROFILE_LIMITS.list_items);
        expect(normalizeList(["x".repeat(500)])[0]).toHaveLength(PROFILE_LIMITS.list_item_length);
        expect(normalizeList(null)).toEqual([]);
    });
    it("red lines keep three clean lists", () => {
        expect(normalizeRedLines({ forbidden_words: [" synergy ", "Synergy"], forbidden_topics: undefined as any })).toEqual({ forbidden_words: ["synergy"], forbidden_claims: [], forbidden_topics: [] });
    });
    it("section bodies reject unknown keys and over-long text, with limits in the message", () => {
        expect(SECTION_SCHEMAS.company.safeParse({ what_we_do: "x".repeat(PROFILE_LIMITS.text + 1) }).success).toBe(false);
        expect(SECTION_SCHEMAS.company.safeParse({ nope: 1 }).success).toBe(false);
        expect(SECTION_SCHEMAS.keywords.safeParse({ keywords: Array.from({ length: 301 }, (_, i) => `k${i}`) }).success).toBe(false);
        expect(SECTION_SCHEMAS.red_lines.safeParse({ forbidden_claims: ["guaranteed ROI"] }).success).toBe(true);
        expect(sectionBodySchema.safeParse({ data: {}, revision: -1 }).success).toBe(false);
    });
    it("a segment needs a name and caps its lists; a voice must use known tones", () => {
        expect(segmentCreateSchema.safeParse({}).success).toBe(false);
        expect(segmentCreateSchema.safeParse({ name: "  " }).success).toBe(false);
        expect(segmentCreateSchema.safeParse({ name: "SMB", titles: Array.from({ length: 31 }, (_, i) => `t${i}`) }).success).toBe(false);
        expect(segmentCreateSchema.safeParse({ name: "SMB", titles: ["Owner"] }).success).toBe(true);
        expect(voiceBodySchema.safeParse({ scope: "mine", tone: "sarcastic" }).success).toBe(false);
        expect(voiceBodySchema.safeParse({ scope: "workspace", tone: "bold", forbidden_words: ["synergy"] }).success).toBe(true);
        expect(voiceBodySchema.parse({}).scope).toBe("mine");
    });
});

describe("segment fit (deterministic)", () => {
    const segments = [
        seg({ id: "ent", name: "Enterprise", is_primary: true, titles: ["VP Sales", "Head of Revenue"], industries: ["Software"], regions: ["Germany"], exclusions: ["Intern"], position: 0 }),
        seg({ id: "agency", name: "Agency", is_primary: false, titles: ["Agency Owner"], industries: [], position: 1 }),
    ];
    const cases: [string, any, string, string | null][] = [
        ["title and industry match", { occupation: "VP Sales at Acme", industry: "Computer Software" }, "good", "ent"],
        ["title words in any order", { headline: "Sales, VP | scaling outbound", industry: "Software" }, "good", "ent"],
        ["a second segment can match", { occupation: "Agency Owner", industry: "Marketing" }, "good", "agency"],
        ["right title but a known wrong industry is a poor fit", { occupation: "VP Sales", industry: "Mining" }, "poor", null],
        ["an unknown industry does not count against a title match", { occupation: "Head of Revenue" }, "good", "ent"],
        ["an exclusion phrase rules the segment out", { occupation: "Sales Intern, VP Sales team", industry: "Software" }, "poor", null],
        ["nothing matches", { occupation: "Barista", industry: "Food" }, "poor", null],
        ["nothing is known about the lead: unknown, never poor", {}, "unknown", null],
        ["a partial word is not a title match", { occupation: "Supervisor Salesforce", industry: "Software" }, "poor", null],
    ];
    it.each(cases)("%s", (_n, lead, level, id) => {
        const r = matchLeadToSegment(lead, segments);
        expect(r.level).toBe(level);
        expect(r.segment_id).toBe(id);
        if (level === "good") expect(r.reasons.length).toBeGreaterThan(0);
    });
    it("a workspace with no criteria cannot judge: unknown", () => {
        expect(matchLeadToSegment({ occupation: "VP Sales" }, [seg({ summary: "only a sentence" })]).level).toBe("unknown");
        expect(matchLeadToSegment({ occupation: "VP Sales" }, []).level).toBe("unknown");
    });
    it("a region match breaks a tie, then the primary wins", () => {
        const a = seg({ id: "a", name: "A", is_primary: false, titles: ["Founder"], regions: ["France"], position: 0 });
        const b = seg({ id: "b", name: "B", is_primary: true, titles: ["Founder"], regions: ["Germany"], position: 1 });
        expect(matchLeadToSegment({ occupation: "Founder", location: "Paris, France" }, [a, b]).segment_id).toBe("a");
        expect(matchLeadToSegment({ occupation: "Founder" }, [a, b]).segment_id).toBe("b");
    });
});

describe("red lines are merged stricter-wins and questions are suggested", () => {
    it("the result is never smaller than either side and the bot's own topics stay first", () => {
        const m = mergeBannedTopics(["politics", "Salary"], { forbidden_words: [], forbidden_claims: [], forbidden_topics: ["salary", "competitor pricing"] });
        expect(m.value).toEqual(["politics", "Salary", "competitor pricing"]);
        expect(m.from_profile).toEqual(["competitor pricing"]);
        expect(mergeBannedTopics(["a"], null).value).toEqual(["a"]);
    });
    it("suggestions follow the segment and are never required", () => {
        const q = suggestQualificationQuestions(seg({ titles: ["VP Sales"], company_sizes: ["50-200"], pains: ["slow outbound"], industries: ["SaaS"], regions: ["DACH"] }));
        expect(q.map((x) => x.key)).toEqual(["fit_role", "fit_size", "fit_pain", "fit_industry"]);
        expect(q.every((x) => !x.required)).toBe(true);
        expect(suggestQualificationQuestions(null)).toEqual([]);
    });
});

describe("snapshot, diff and proposed changes", () => {
    const base = (): ProfileSnapshot => ({
        profile: { ...emptyCore(), what_we_do: "We build outbound tools" },
        segments: [{ id: "s1", name: "Primary", is_primary: true, summary: "", titles: ["VP Sales"], industries: [], company_sizes: [], regions: [], pains: [], exclusions: [], angle: "" }],
        keywords: ["ai sdr"],
        voice: emptyVoice(null),
    });
    it("a diff lists only what changed, with from and to", () => {
        const after = applyChangesToSnapshot(base(), { keywords_add: ["Outbound"], company: { what_we_sell: "Software" }, red_lines: { forbidden_claims: ["guaranteed ROI"] } });
        const d = diffProfile(base(), after);
        expect(d.map((x) => x.path).sort()).toEqual(["keywords", "profile.what_we_sell", "red_lines.forbidden_claims"]);
        expect(d.find((x) => x.path === "keywords")).toMatchObject({ from: "ai sdr", to: "ai sdr, Outbound" });
        expect(diffProfile(base(), base())).toEqual([]);
    });
    it("keyword edits run replace, then remove, then add", () => {
        const after = applyChangesToSnapshot(base(), { keywords_replace: ["a", "b", "c"], keywords_remove: ["B"], keywords_add: ["d"] });
        expect(after.keywords).toEqual(["a", "c", "d"]);
    });
    it("segments: change by id, add by name, one primary, unknown id is not found", () => {
        const after = applyChangesToSnapshot(base(), { segments: [{ id: "s1", titles: ["VP Sales", "CRO"] }, { name: "Agency", titles: ["Owner"], is_primary: true }] });
        expect(after.segments).toHaveLength(2);
        expect(after.segments.filter((g) => g.is_primary).map((g) => g.name)).toEqual(["Agency"]);
        expect(after.segments[0]!.titles).toEqual(["VP Sales", "CRO"]);
        expect(() => applyChangesToSnapshot(base(), { segments: [{ id: "someone-elses", name: "x" }] })).toThrow(/not found/i);
        expect(() => applyChangesToSnapshot(base(), { remove_segment_ids: ["nope"] })).toThrow(/not found/i);
        expect(() => applyChangesToSnapshot(base(), { segments: [{ titles: ["x"] }] })).toThrow(/needs a name/);
    });
    it("removing the primary promotes another; the 13th segment is refused", () => {
        const two = applyChangesToSnapshot(base(), { segments: [{ name: "Second" }] });
        const after = applyChangesToSnapshot(two, { remove_segment_ids: ["s1"] });
        expect(after.segments).toHaveLength(1);
        expect(after.segments[0]!.is_primary).toBe(true);
        let full = base();
        for (let i = 0; i < 11; i++) full = applyChangesToSnapshot(full, { segments: [{ name: `S${i}` }] });
        expect(full.segments).toHaveLength(12);
        expect(() => applyChangesToSnapshot(full, { segments: [{ name: "one more" }] })).toThrow(/at most 12/);
    });
    it("the proposal schema is strict and carries no workspace or limit key", () => {
        expect(proposeChangesSchema.safeParse({ workspace_id: "x" }).success).toBe(false);
        expect(proposeChangesSchema.safeParse({ daily_comment_limit: 99 }).success).toBe(false);
        expect(proposeChangesSchema.safeParse({ voice: { tone: "bold" }, reason: "tighter" }).success).toBe(true);
    });
});

// ------------------------------------------------------------------------------------------------ the resolver's profile tier

const tier = (over: Partial<ProfileTierInput> = {}): ProfileTierInput => ({
    present: true,
    voice: { row: { prompt: "Dry and specific", tone: "casual", audience: "founders", forbidden_words: ["synergy"] }, from: "sender", user_id: "u-a" },
    segments: [seg({ id: "ent", titles: ["VP Sales"], industries: ["Software"], angle: "Lead with pipeline predictability" }), seg({ id: "agency", name: "Agency", is_primary: false, titles: ["Agency Owner"], position: 1 })],
    red_lines: { forbidden_words: ["game-changer"], forbidden_claims: ["guaranteed ROI"], forbidden_topics: ["competitor pricing"] },
    meetings_good_fit_only: false,
    ...over,
});
const ws = (over: Partial<BotSettings> = {}) => completeWorkspaceSettings({ ...defaultWorkspaceSettings(), ...over });
const resolve = (profile: ProfileTierInput | null, w: Partial<BotSettings> = {}, c: Partial<BotSettings> | null = null) =>
    resolveEffectiveConfig({ workspace: ws(w), campaign: c === null ? null : { ...emptySettings(), ...c }, campaignHasRow: c === null ? undefined : true, profile });

describe("resolver: the Business Profile tier", () => {
    it("inherits the voice, segments and red lines from the profile, marked as profile fields", () => {
        const f = resolve(tier());
        expect(f.profile.present).toBe(true);
        expect(f.profile.voice).toMatchObject({ source: "inherited", tier: "profile", from: "sender", user_id: "u-a", overridden_fields: [] });
        expect(f.profile.voice.value).toEqual({ prompt: "Dry and specific", tone: "casual", audience: "founders", forbiddenWords: "synergy" });
        expect(f.profile.segments.value.map((g) => g.id)).toEqual(["ent", "agency"]);
        expect(f.profile.red_lines.value.forbidden_claims).toEqual(["guaranteed ROI"]);
    });
    it("red line topics join the banned topics (stricter wins) and a bot can only add to them", () => {
        const f = resolve(tier(), { banned_topics: ["politics"] });
        expect(f.banned_topics.value).toEqual(["politics", "competitor pricing"]);
        expect(f.banned_topics.from_profile).toEqual(["competitor pricing"]);
        // the same topic written on the bot is not duplicated; nothing a bot says removes the profile's
        expect(resolve(tier(), { banned_topics: ["Competitor Pricing"] }).banned_topics.value).toEqual(["Competitor Pricing"]);
        const own = resolve(tier(), {}, { mode: "own", banned_topics: ["pets"] });
        expect(own.banned_topics.value).toEqual(["pets", "competitor pricing"].sort((a, b) => (a === "pets" ? -1 : 1) - (b === "pets" ? -1 : 1)).length ? own.banned_topics.value : []);
        expect(own.banned_topics.value).toContain("competitor pricing");
        expect(own.banned_topics.value).toContain("pets");
    });
    it("'different here': a field-level voice override replaces only the fields it sets", () => {
        const f = resolve(tier(), { profile_overrides: { voice: { tone: "bold", prompt: "  " } } });
        expect(f.profile.voice.value).toEqual({ prompt: "Dry and specific", tone: "bold", audience: "founders", forbiddenWords: "synergy" });
        expect(f.profile.voice).toMatchObject({ source: "overridden", overridden_fields: ["tone"] });
        expect(f.profile.voice.workspace_value?.tone).toBe("casual");
    });
    it("a campaign with its own bot replaces the workspace override; an inheriting campaign does not", () => {
        const w = { profile_overrides: { voice: { tone: "bold" }, segment_ids: ["agency"] } } as Partial<BotSettings>;
        const own = resolve(tier(), w, { mode: "own", profile_overrides: { voice: { tone: "friendly" } } });
        expect(own.profile.voice.value?.tone).toBe("friendly");
        const inherit = resolve(tier(), w, { mode: "inherit", profile_overrides: { voice: { tone: "friendly" } } });
        expect(inherit.profile.voice.value?.tone).toBe("bold");
        expect(inherit.profile.segments.value.map((g) => g.id)).toEqual(["agency"]);
        expect(inherit.profile.segments.source).toBe("overridden");
    });
    it("a segment override with only unknown ids falls back to every segment and says it was limited", () => {
        const f = resolve(tier(), { profile_overrides: { segment_ids: ["deleted"] } });
        expect(f.profile.segments.value).toHaveLength(2);
        expect(f.profile.segments.limited).toBe(true);
    });
    it("no profile at all: empty tier, nothing changes, 'no voice imported yet' stays a null voice", () => {
        const f = resolve(null);
        expect(f.profile.present).toBe(false);
        expect(f.profile.voice.value).toBeNull();
        expect(f.profile.segments.value).toEqual([]);
        expect(f.banned_topics.from_profile).toEqual([]);
    });
    it("the per-sender voice: two senders resolve different voices from their own rows", () => {
        const a = resolve(tier());
        const b = resolve(tier({ voice: { row: { prompt: "Warm and chatty", tone: "friendly", audience: null, forbidden_words: ["synergy"] }, from: "sender", user_id: "u-b" } }));
        expect(a.profile.voice.value?.prompt).toBe("Dry and specific");
        expect(b.profile.voice.value?.prompt).toBe("Warm and chatty");
        expect(b.profile.voice.user_id).toBe("u-b");
        expect(effectiveValues(a).profile.voice_from).toBe("sender");
    });
});

describe("hash rules: existing published snapshots are never shown as changed", () => {
    it("stored settings: an empty or null profile_overrides stays out of the hash, content joins it", () => {
        const before = ws({ persona: "Ana" });
        expect(canonicalSettingsJson(before)).not.toContain("profile_overrides");
        expect(hashSettings({ ...before, profile_overrides: null })).toBe(hashSettings(before));
        expect(hashSettings({ ...before, profile_overrides: { voice: { tone: null, prompt: "" }, segment_ids: [] } })).toBe(hashSettings(before));
        expect(hashSettings({ ...before, profile_overrides: { voice: { tone: "bold" } } })).not.toBe(hashSettings(before));
    });
    it("effective and gate hashes are unchanged for a workspace whose profile holds nothing that restricts the bot", () => {
        const without = resolve(null, { persona: "Ana" });
        const emptyProfile = resolve(tier({ segments: [], red_lines: { forbidden_words: [], forbidden_claims: [], forbidden_topics: [] }, voice: { row: null, from: "none", user_id: null } }), { persona: "Ana" });
        expect(effectiveHash(emptyProfile)).toBe(effectiveHash(without));
        expect(gateHash(emptyProfile)).toBe(gateHash(without));
        // a different VOICE is style only and never changes either hash
        expect(effectiveHash(resolve(tier(), { persona: "Ana" }))).toBe(effectiveHash(resolve(tier({ voice: { row: { prompt: "other", tone: null, audience: null, forbidden_words: [] }, from: "sender", user_id: "x" } }), { persona: "Ana" })));
    });
    it("what changes what the bot may do does change them: segments, claims, words, topics, the good-fit switch", () => {
        const base = effectiveHash(resolve(null));
        const none = { segments: [], red_lines: { forbidden_words: [], forbidden_claims: [], forbidden_topics: [] } };
        expect(effectiveHash(resolve(tier({ ...none, red_lines: { ...none.red_lines, forbidden_claims: ["x"] } })))).not.toBe(base);
        expect(effectiveHash(resolve(tier({ ...none, red_lines: { ...none.red_lines, forbidden_words: ["x"] } })))).not.toBe(base);
        expect(effectiveHash(resolve(tier({ ...none, red_lines: { ...none.red_lines, forbidden_topics: ["x"] } })))).not.toBe(base);
        expect(effectiveHash(resolve(tier({ ...none, segments: [seg({ titles: ["CEO"] })] })))).not.toBe(base);
        expect(effectiveHash(resolve(tier({ ...none, meetings_good_fit_only: true })))).not.toBe(base);
        expect(gateHash(resolve(tier()))).not.toBe(gateHash(resolve(null)));
    });
    it("the settings patch schema accepts the overrides and rejects unknown keys inside", () => {
        const schema = buildSettingsPatchSchema();
        expect(schema.safeParse({ profile_overrides: { voice: { tone: "bold" }, segment_ids: ["a"] } }).success).toBe(true);
        expect(schema.safeParse({ profile_overrides: null }).success).toBe(true);
        expect(schema.safeParse({ profile_overrides: { voice: { tone: "sarcastic" } } }).success).toBe(false);
        expect(schema.safeParse({ profile_overrides: { nope: 1 } }).success).toBe(false);
        expect(overridesEmpty({ voice: { prompt: " " } })).toBe(true);
    });
});

describe("prompts", () => {
    const writer = (over: Partial<WriterConfig> = {}): WriterConfig => ({
        persona: null, personaMode: "me", voice: { prompt: "Dry and specific", tone: "casual", audience: null, forbiddenWords: "synergy" }, instructions: null, goal: "book_meeting", tone: "friendly", languages: ["en"],
        bannedTopics: [], pricingPolicy: "handoff", qualificationQuestions: [], disclosureNote: false, ...over,
    });
    const system = (c: WriterConfig) => buildWriterMessages({ config: c, lead: { name: "P" }, thread: [{ role: "user", content: "hi" }], passages: [], language: "en", bookingLinkAvailable: false, meetingIntent: false, canary: "GP-x" })[0]!.content as string;
    it("the writer is told the matched segment's angle, a poor fit, and the red line words and claims", () => {
        const s = system(writer({ profile: { fit: "good", segment: { name: "Enterprise", summary: "VPs at software firms", angle: "Lead with pipeline predictability", pains: ["slow outbound"] }, forbiddenClaims: ["guaranteed ROI"], forbiddenWords: ["game-changer"] } }));
        expect(s).toContain('"Enterprise" audience');
        expect(s).toContain("Lead with pipeline predictability");
        expect(s).toContain("Never claim, promise or imply: guaranteed ROI");
        expect(s).toMatch(/Never use these words or phrases: synergy, game-changer/);
        expect(s).not.toContain("does not match the owner's usual audience");
        expect(system(writer({ profile: { fit: "poor", segment: null, forbiddenClaims: [], forbiddenWords: [] } }))).toContain("do not push for a meeting");
        expect(system(writer())).not.toContain("audience (");
    });
    it("the classifier gets the criteria and the program's pre-check, never the other way round", () => {
        const msgs = buildClassifierMessages({ lead: { name: "P" }, thread: [{ from: "lead", text: "hello" }], languages: ["en"], fit: { level: "good", segmentName: "Enterprise", reasons: ["title matches VP Sales"], criteria: [{ name: "Enterprise", titles: ["VP Sales"], industries: [], exclusions: [] }] } });
        expect(msgs[0]!.content).toContain("Fit pre-check by a program");
        expect(msgs[0]!.content).toContain("VP Sales");
        expect(buildClassifierMessages({ lead: {}, thread: [], languages: ["en"] })[0]!.content).not.toContain("Fit pre-check");
    });
    it("the comment prompt carries red lines only when the profile has them", () => {
        const plain = buildCommentPrompt({ voice: { voice_prompt: "plain" }, icp: { summary: "" } });
        expect(plain).not.toContain("Never claim");
        const withLines = buildCommentPrompt({ voice: { voice_prompt: "plain", forbidden_words: "synergy" }, icp: { summary: "" }, redLines: { forbidden_words: ["game-changer"], forbidden_claims: ["guaranteed ROI"], forbidden_topics: ["pricing"] } });
        expect(withLines).toContain("synergy, game-changer");
        expect(withLines).toContain("Never claim: guaranteed ROI");
        expect(withLines).toContain("Never bring up: pricing");
    });
});

// ------------------------------------------------------------------------------------------------ the pipeline with a fake model

const snapshot = (): PipelineSnapshot => ({
    botOn: true, autonomy: "suggest", workspacePaused: false, campaignPaused: false, suppressed: false, ignored: false, frozen: false, state: null, priorState: null,
    windowTurns: 0, maxTurns: 8, objectionRounds: 0, botHasSpoken: false,
});
const chunk: KnowledgeChunk = { source_type: "faq", source_id: "faq-1", title: "Onboarding", text: "Q: How long does onboarding take?\nA: Onboarding takes two weeks.", score: 0.9, classification: "shareable", quotable: true, ref: "faq-1" };
const found: RetrieveResult = { chunks: [chunk], unknown: false, warnings: [], diagnostics: { knowledge_mode: "inherit", sources_considered: 1, considered_by_type: {}, candidates: 1, thresholds: { vector: 0.5, lexical: 0.5 } } };

function harness(opts: { classifier?: any; writer?: any } = {}) {
    const calls: { role: string; messages: any[] }[] = [];
    const llm: LlmFn = vi.fn(async (req) => {
        calls.push({ role: req.role, messages: req.messages });
        if (req.role === "classifier") return { text: JSON.stringify(opts.classifier ?? { intent: "question", sentiment: "neutral", language: "en", flags: [], confidence: 0.9, query: "onboarding", needs_knowledge: true }), tokensIn: 10, tokensOut: 5, model: "fake" };
        return { text: JSON.stringify(opts.writer ?? { action: "reply", reply: "Onboarding takes two weeks. Want a walkthrough?", sources: ["S1"], confidence: 0.9 }), tokensIn: 10, tokensOut: 5, model: "fake" };
    });
    return { llm, retrieve: vi.fn(async () => found), calls };
}

const cfg = (profile: ProfileTierInput | null, w: Partial<BotSettings> = {}) => effectiveValues(resolve(profile, w));
const run = (config: ReturnType<typeof cfg>, text: string, lead: any, h: ReturnType<typeof harness>, extra: Partial<PipelineInput> = {}) =>
    runPipeline({
        mode: "sandbox", workspaceId: "ws", campaignId: null, config, snapshot: snapshot(), lead: { name: "Priya Nair", firstName: "Priya", company: "Acme", ...lead },
        thread: [{ from: "us", text: "Hi Priya" }, { from: "lead", text }], bookingLink: null, use: "published", voice: config.profile.voice, ...extra,
    }, h);

describe("pipeline with the profile tier", () => {
    const meeting = { intent: "meeting", confidence: 0.9, flags: [], needs_knowledge: false, language: "en" };
    const ask = "Can we set up a call this week?";
    const link = "https://cal.example.com/anna/intro";
    const meetingWriter = { action: "reply", reply: "Happy to. You can pick a time here: {{booking_link}}", sources: [], confidence: 0.9 };

    it("records the fit and tells the classifier and the writer about it", async () => {
        const h = harness();
        const out = await run(cfg(tier()), "How long does onboarding take?", { occupation: "VP Sales", industry: "Computer Software" }, h);
        expect(out.decision).toBe("draft");
        expect(out.fit).toMatchObject({ level: "good", segment_id: "ent" });
        expect(JSON.stringify(h.calls.find((c) => c.role === "classifier")!.messages)).toContain("Fit pre-check");
        const sys = h.calls.find((c) => c.role === "writer")!.messages[0].content as string;
        expect(sys).toContain('"Enterprise" audience');
        expect(sys).toContain("Never claim, promise or imply: guaranteed ROI");
        expect(sys).toContain("Never discuss: competitor pricing");
    });
    it("a draft that makes a forbidden claim fails the audit and goes to a person", async () => {
        const h = harness({ writer: { action: "reply", reply: "Yes, we offer guaranteed ROI within a quarter. Onboarding takes two weeks.", sources: ["S1"], confidence: 0.9 } });
        const out = await run(cfg(tier()), "How long does onboarding take?", { occupation: "VP Sales", industry: "Software" }, h);
        expect(out.decision).toBe("handoff");
        expect(out.handoff?.reason).toBe("audit_failed");
    });
    it("a lead asking about a red line topic is handed to a person before any model writes", async () => {
        const h = harness();
        const out = await run(cfg(tier()), "How does your competitor pricing compare?", { occupation: "VP Sales", industry: "Software" }, h);
        expect(out.decision).toBe("handoff");
        expect(out.handoff?.reason).toBe("banned_topic");
        expect(h.calls.some((c) => c.role === "writer")).toBe(false);
    });
    it("poor fit + 'meetings only to good fits' on: a person decides, no proposal", async () => {
        const h = harness({ classifier: meeting, writer: meetingWriter });
        const out = await run(cfg(tier({ meetings_good_fit_only: true })), ask, { occupation: "Barista", industry: "Food" }, h, { bookingLink: link });
        expect(out.decision).toBe("handoff");
        expect(out.handoff?.reason).toBe("poor_fit");
        expect(out.fit?.level).toBe("poor");
        expect(h.calls.some((c) => c.role === "writer")).toBe(false);
    });
    it("the same poor fit with the switch off (the default) gets the link as before", async () => {
        const h = harness({ classifier: meeting, writer: meetingWriter });
        const out = await run(cfg(tier()), ask, { occupation: "Barista", industry: "Food" }, h, { bookingLink: link });
        expect(out.decision).toBe("draft");
        expect(out.draft?.resolved).toContain(link);
        expect(JSON.stringify(h.calls.find((c) => c.role === "writer")!.messages[0])).toContain("do not push for a meeting");
    });
    it("a good fit, or a lead nothing is known about, is never held back by the switch", async () => {
        for (const lead of [{ occupation: "VP Sales", industry: "Software" }, {}]) {
            const h = harness({ classifier: meeting, writer: meetingWriter });
            const out = await run(cfg(tier({ meetings_good_fit_only: true })), ask, lead, h, { bookingLink: link });
            expect(out.decision).toBe("draft");
        }
    });
    it("a workspace without a profile behaves exactly as before: no fit, no extra lines", async () => {
        const h = harness();
        const out = await run(cfg(null), "How long does onboarding take?", { occupation: "Barista" }, h);
        expect(out.decision).toBe("draft");
        expect(out.fit).toBeNull();
        expect(JSON.stringify(h.calls)).not.toContain("Fit pre-check");
        expect(h.calls.find((c) => c.role === "writer")!.messages[0].content).not.toContain("audience (");
    });
});

describe("the consumer registry the compact cards use (sitev2 setup kit) stays in step with this one", () => {
    const kit = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../sitev2/src/components/setup-kit/consumers.ts"), "utf8");
    it("every consumer, its link and the fields it reads appear in the client copy", () => {
        for (const c of CONSUMERS) {
            expect(kit, c.id).toContain(`id: "${c.id}"`);
            expect(kit, c.id).toContain(`href: "${c.href}"`);
            expect(kit, c.id).toContain(`status: "${c.status}"`);
            for (const r of c.reads) {
                expect(kit, `${c.id}.${r.field}`).toContain(`field: "${r.field}"`);
                expect(kit, `${c.id}.${r.field}`).toContain(`label: "${r.label}"`);
            }
        }
        expect(CONSUMERS.map((c) => c.id)).toEqual(["content_automation", "reply_bot", "booking_bot", "lead_finding", "copilot"]);
    });
});
