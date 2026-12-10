/**
 * The bot config resolver (research/ai-sales-bot-design.md sections 3.2 and 3.3), table tests for every field and
 * knowledge mode: replace, extend, stricter-wins, locked, subset, the autonomy ceiling, the campaign mode, the legacy
 * read-through, plus the settings validation and the knowledge set rules. Pure functions: no database.
 */
import { describe, expect, it } from "vitest";
import {
    LOCKED_HANDOFF_RULES, buildSettingsPatchSchema, canonicalSettingsJson, completeWorkspaceSettings, crossFieldViolations, defaultWorkspaceSettings,
    effectiveHash, effectiveValues, emptySettings, hashSettings, resolveEffectiveConfig, resolveKnowledgeSet, type BotSettings, type SourceRow,
} from "../lib/bot-config.js";

const ws = (over: Partial<BotSettings> = {}) => completeWorkspaceSettings({ ...defaultWorkspaceSettings(), ...over });
const camp = (over: Partial<BotSettings> = {}): BotSettings => ({ ...emptySettings(), ...over });
const resolve = (w: Partial<BotSettings>, c: Partial<BotSettings> | null, extra: any = {}) =>
    resolveEffectiveConfig({ workspace: ws(w), campaign: c === null ? null : camp(c), campaignHasRow: c === null ? undefined : true, ...extra });

describe("replace fields (persona, instructions, goal, tone, hours, delays)", () => {
    const cases: [string, Partial<BotSettings>, Partial<BotSettings>, string, unknown][] = [
        ["persona", { persona: "Workspace Ana" }, { persona: "Campaign Bo" }, "persona", "Campaign Bo"],
        ["instructions", { instructions: "ws" }, { instructions: "camp" }, "instructions", "camp"],
        ["goal", { goal: "book_meeting" }, { goal: "qualify" }, "goal", "qualify"],
        ["tone", { tone: "friendly" }, { tone: "direct" }, "tone", "direct"],
        ["working hours", { working_hours: null }, { working_hours: { timezone: "Europe/Berlin", days: { monday: { active: true, from: "09:00", to: "17:00" } } } }, "working_hours", { timezone: "Europe/Berlin", days: { monday: { active: true, from: "09:00", to: "17:00" } } }],
    ];
    it.each(cases)("%s: the campaign wins when it has its own bot", (_n, w, c, field, expected) => {
        const r: any = resolve(w, { mode: "own", ...c });
        expect(r[field].value).toEqual(expected);
        expect(r[field].source).toBe("overridden");
        expect(r[field].workspace_value).toEqual((ws(w) as any)[field]);
    });
    it.each(cases)("%s: the workspace value shows when the campaign uses the workspace bot, and when its value is null", (_n, w, c, field) => {
        const inherit: any = resolve(w, { mode: "inherit", ...c });
        expect(inherit[field].value).toEqual((ws(w) as any)[field]);
        expect(inherit[field].source).toBe("inherited");
        const nulled: any = resolve(w, { mode: "own" });
        expect(nulled[field].source).toBe("inherited");
    });
    it("reply delay: replaced as a pair, floor of 2 minutes, never shorter than the minimum", () => {
        const r = resolve({}, { mode: "own", reply_delay_min_minutes: 5, reply_delay_max_minutes: 20 });
        expect([r.reply_delay_min_minutes.value, r.reply_delay_max_minutes.value]).toEqual([5, 20]);
        const floor = resolve({ reply_delay_min_minutes: 0 as any, reply_delay_max_minutes: 1 as any }, null);
        expect(floor.reply_delay_min_minutes.value).toBe(2);
        expect(floor.reply_delay_max_minutes.value).toBeGreaterThanOrEqual(2);
    });
});

describe("autonomy: stricter wins, bounded by the ceiling", () => {
    const levels = ["off", "suggest", "assist", "autopilot"] as const;
    const rank = (l: string) => levels.indexOf(l as any);
    for (const ceiling of levels) for (const workspaceLevel of levels) for (const campaignLevel of [null, ...levels] as const) {
        it(`ceiling ${ceiling}, workspace ${workspaceLevel}, campaign ${campaignLevel}`, () => {
            const r = resolve({ autonomy_ceiling: ceiling, autonomy_level: workspaceLevel }, { autonomy_level: campaignLevel });
            const wsEffective = rank(workspaceLevel) <= rank(ceiling) ? workspaceLevel : ceiling;
            const expected = campaignLevel === null ? wsEffective : rank(campaignLevel) <= rank(ceiling) ? campaignLevel : ceiling;
            expect(r.autonomy_level.value).toBe(expected);
            expect(rank(r.autonomy_level.value)).toBeLessThanOrEqual(rank(ceiling));
            if (campaignLevel !== null && rank(campaignLevel) > rank(ceiling)) {
                expect(r.autonomy_level.limited).toBe(true);
                expect(r.autonomy_level.source).toBe("inherited");
            }
        });
    }
    it("the ceiling is locked and selectable levels never include autopilot in this stage", () => {
        const r = resolve({ autonomy_ceiling: "autopilot" }, {});
        expect(r.autonomy_ceiling.source).toBe("locked");
        expect(r.autonomy_level.selectable).toEqual(["off", "suggest", "assist"]);
        expect(resolve({ autonomy_ceiling: "suggest" }, {}).autonomy_level.selectable).toEqual(["off", "suggest"]);
    });
    it("a new workspace defaults to Suggest with a Suggest ceiling", () => {
        const d = defaultWorkspaceSettings();
        expect([d.autonomy_level, d.autonomy_ceiling]).toEqual(["suggest", "suggest"]);
    });
});

describe("caps and max turns: the lower value wins", () => {
    it.each([
        [6, 12, 6, true, "inherited"],
        [6, 4, 4, undefined, "overridden"],
        [6, 6, 6, undefined, "overridden"],
        [6, null, 6, undefined, "inherited"],
    ] as const)("workspace %s, campaign %s gives %s", (w, c, expected, limited, source) => {
        const r = resolve({ max_turns: w }, { max_turns: c });
        expect(r.max_turns.value).toBe(expected);
        expect(r.max_turns.limited).toBe(limited);
        expect(r.max_turns.source).toBe(source);
    });
    it("each cap resolves on its own", () => {
        const r = resolve({ caps: { max_messages_per_day: 20, max_new_conversations_per_day: 30, max_bookings_per_day: 3 } }, { caps: { max_messages_per_day: 50, max_new_conversations_per_day: 10 } });
        expect(r.caps.max_messages_per_day).toMatchObject({ value: 20, limited: true });
        expect(r.caps.max_new_conversations_per_day).toMatchObject({ value: 10, source: "overridden" });
        expect(r.caps.max_bookings_per_day).toMatchObject({ value: 3, source: "inherited" });
    });
    it("caps apply even when the campaign uses the workspace bot (safety fields are honoured in both modes)", () => {
        const r = resolve({ max_turns: 8 }, { mode: "inherit", max_turns: 3 });
        expect(r.max_turns.value).toBe(3);
    });
});

describe("pricing policy: the strictest wins", () => {
    it.each([
        ["handoff", "quote_allowed", "handoff", true],
        ["quote_allowed", "handoff", "handoff", undefined],
        ["range_only", "quote_allowed", "range_only", true],
        ["range_only", "handoff", "handoff", undefined],
        ["quote_allowed", "range_only", "range_only", undefined],
    ] as const)("workspace %s, campaign %s gives %s", (w, c, expected, limited) => {
        const r = resolve({ pricing_policy: w }, { pricing_policy: c });
        expect(r.pricing_policy.value).toBe(expected);
        expect(r.pricing_policy.limited).toBe(limited);
    });
});

describe("union fields: banned topics and handoff rules", () => {
    it("banned topics are the union, case-insensitive, and the campaign only adds", () => {
        const r = resolve({ banned_topics: ["Politics"] }, { banned_topics: ["politics", "Religion"] });
        expect(r.banned_topics.value).toEqual(["Politics", "Religion"]);
        expect(r.banned_topics.added).toEqual(["Religion"]);
        expect(r.banned_topics.source).toBe("overridden");
        expect(resolve({ banned_topics: ["a"] }, {}).banned_topics.source).toBe("inherited");
    });
    it("handoff rules: the locked set is always there, custom rules union without duplicates", () => {
        const r = resolve({ handoff_rules: [{ trigger: "Asks for a refund" }] }, { handoff_rules: [{ trigger: "asks for a refund" }, { trigger: "Mentions a competitor" }] });
        expect(r.handoff_rules.value.locked).toEqual([...LOCKED_HANDOFF_RULES]);
        expect(r.handoff_rules.value.custom.map((x) => [x.trigger, x.origin])).toEqual([["Asks for a refund", "workspace"], ["Mentions a competitor", "campaign"]]);
        expect(r.handoff_rules.source).toBe("overridden");
        expect(resolve({}, {}).handoff_rules.source).toBe("locked");
        expect(resolve({}, null).handoff_rules.value.locked.length).toBe(LOCKED_HANDOFF_RULES.length);
    });
});

describe("disclosure: workspace text required, a campaign may add", () => {
    it("keeps the workspace text and appends an addendum", () => {
        const r = resolve({ disclosure_text: "I am an AI assistant." }, { disclosure_text: "Ask for a person any time." });
        expect(r.disclosure.value).toBe("I am an AI assistant. Ask for a person any time.");
        expect(r.disclosure.workspace_text).toBe("I am an AI assistant.");
        expect(r.disclosure.source).toBe("overridden");
    });
    it("is locked when the campaign adds nothing, and never empty", () => {
        const r = resolve({ disclosure_text: null as any }, {});
        expect(r.disclosure.source).toBe("locked");
        expect(r.disclosure.value.length).toBeGreaterThan(10);
    });
    it("the workspace row cannot be saved without a disclosure", () => {
        expect(crossFieldViolations({ ...defaultWorkspaceSettings(), disclosure_text: "  " }, "workspace").map((v) => v.field)).toContain("disclosure_text");
    });
});

describe("subset fields: languages and meeting types", () => {
    it("languages: the campaign narrows the workspace list; unknown ones are dropped", () => {
        const r = resolve({ languages: ["en", "de", "fr"] }, { mode: "own", languages: ["de", "es"] });
        expect(r.languages.value).toEqual(["de"]);
        expect(r.languages.limited).toBe(true);
    });
    it("languages: nothing allowed falls back to the workspace list", () => {
        const r = resolve({ languages: ["en"] }, { mode: "own", languages: ["es"] });
        expect(r.languages.value).toEqual(["en"]);
        expect(r.languages.limited).toBe(true);
    });
    it("meeting types: subset of the workspace allow-list; an empty allow-list does not restrict", () => {
        expect(resolve({ meeting_type_ids: ["a", "b"] }, { mode: "own", meeting_type_ids: ["b", "z"] }).meeting_type_ids.value).toEqual(["b"]);
        expect(resolve({ meeting_type_ids: [] }, { mode: "own", meeting_type_ids: ["z"] }).meeting_type_ids.value).toEqual(["z"]);
        expect(resolve({ meeting_type_ids: ["a"] }, { mode: "inherit", meeting_type_ids: ["a"] }).meeting_type_ids.source).toBe("inherited");
    });
});

describe("qualification questions: extend or replace", () => {
    const wsQ = [{ key: "role", text: "What is your role?", required: true }];
    const cQ = [{ key: "budget", text: "Is there a budget?", required: false }, { key: "role", text: "Duplicate", required: false }];
    it("extend (default) adds to the workspace list without duplicate keys", () => {
        const r = resolve({ qualification_questions: wsQ }, { mode: "own", qualification_questions: cQ });
        expect(r.qualification_questions.value.map((q) => q.key)).toEqual(["role", "budget"]);
    });
    it("replace uses only the campaign list", () => {
        const r = resolve({ qualification_questions: wsQ }, { mode: "own", qualification_questions: cQ, qualification_mode: "replace" });
        expect(r.qualification_questions.value.map((q) => q.key)).toEqual(["budget", "role"]);
    });
});

describe("the legacy campaign columns show through", () => {
    const legacy = { live_loop_enabled: true, goal: "schedule_meeting", goal_mapped: "book_meeting" as const, max_exchanges: 5, instructions: "Be brief.", sop_document_id: "sop-1" };
    it("a campaign with no saved bot shows its legacy goal, exchanges and instructions", () => {
        const r = resolveEffectiveConfig({ workspace: ws({ goal: "qualify", max_turns: 8 }), campaign: emptySettings(), campaignHasRow: false, legacy });
        expect(r.goal).toMatchObject({ value: "book_meeting", origin: "legacy", source: "overridden" });
        expect(r.max_turns).toMatchObject({ value: 5, origin: "legacy" });
        expect(r.instructions).toMatchObject({ value: "Be brief.", origin: "legacy" });
        expect(r.knowledge_mode).toMatchObject({ value: "extend", origin: "legacy" });
    });
    it("legacy exchanges can only tighten the workspace cap", () => {
        const r = resolveEffectiveConfig({ workspace: ws({ max_turns: 3 }), campaign: emptySettings(), campaignHasRow: false, legacy });
        expect(r.max_turns.value).toBe(3);
    });
    it("a campaign that chose the workspace bot explicitly ignores the legacy content values", () => {
        const r = resolveEffectiveConfig({ workspace: ws({ goal: "qualify" }), campaign: camp({ mode: "inherit" }), campaignHasRow: true, legacy });
        expect(r.goal).toMatchObject({ value: "qualify", source: "inherited" });
        expect(r.instructions.value).toBeNull();
    });
    it("an explicit campaign value beats the legacy column", () => {
        const r = resolveEffectiveConfig({ workspace: ws(), campaign: camp({ mode: "own", goal: "ask_referral" }), campaignHasRow: true, legacy });
        expect(r.goal).toMatchObject({ value: "ask_referral" });
        expect((r.goal as any).origin).toBeUndefined();
    });
});

describe("the workspace itself and the hash", () => {
    it("resolves without a campaign and is stable", () => {
        const a = resolveEffectiveConfig({ workspace: ws({ persona: "Ana" }), campaign: null });
        expect(a.mode).toBe("own");
        expect(effectiveValues(a).persona).toBe("Ana");
        expect(effectiveHash(a)).toBe(effectiveHash(resolveEffectiveConfig({ workspace: ws({ persona: "Ana" }), campaign: null })));
        expect(effectiveHash(a)).not.toBe(effectiveHash(resolveEffectiveConfig({ workspace: ws({ persona: "Bo" }), campaign: null })));
    });
    it("a settings hash ignores key order", () => {
        const a = { ...defaultWorkspaceSettings(), caps: { max_bookings_per_day: 1, max_messages_per_day: 2 } };
        const b = { ...defaultWorkspaceSettings(), caps: { max_messages_per_day: 2, max_bookings_per_day: 1 } };
        expect(hashSettings(a)).toBe(hashSettings(b));
        expect(canonicalSettingsJson(a)).toBe(canonicalSettingsJson(b));
    });
});

describe("validation (zod) with ranges", () => {
    const schema = buildSettingsPatchSchema();
    const bad = (patch: unknown) => schema.safeParse(patch).success === false;
    it.each([
        [{ max_turns: 0 }], [{ max_turns: 21 }], [{ max_turns: 2.5 }], [{ max_turns: "5" }],
        [{ goal: "sell_everything" }], [{ tone: "angry" }], [{ autonomy_level: "turbo" }],
        [{ languages: [] }], [{ languages: ["english"] }],
        [{ reply_delay_min_minutes: 1 }], [{ reply_delay_max_minutes: 2000 }], [{ reply_delay_min_minutes: 30, reply_delay_max_minutes: 10 }],
        [{ working_hours: { timezone: "Mars/Base", days: {} } }],
        [{ working_hours: { timezone: "Europe/Berlin", days: { monday: { active: true, from: "17:00", to: "09:00" } } } }],
        [{ working_hours: { timezone: "Europe/Berlin", days: { monday: { active: true, from: "9am", to: "5pm" } } } }],
        [{ qualification_questions: Array.from({ length: 6 }, (_, i) => ({ key: `q${i}`, text: "t", required: true })) }],
        [{ qualification_questions: [{ key: "a", text: "t", required: false }, { key: "a", text: "u", required: false }] }],
        [{ banned_topics: [""] }], [{ handoff_rules: [{ trigger: "" }] }], [{ persona: "x".repeat(2001) }], [{ unknown_field: 1 }],
        [{ caps: { max_bookings_per_day: 0 } }], [{ caps: { surprise: 1 } }],
    ])("rejects %j", (patch) => expect(bad(patch)).toBe(true));
    it("accepts a full valid patch", () => {
        expect(
            schema.safeParse({
                persona: "Ana", goal: "qualify", tone: "warm", languages: ["en", "pt-BR"], max_turns: 8, reply_delay_min_minutes: 2, reply_delay_max_minutes: 10,
                working_hours: { timezone: "Europe/Berlin", days: { monday: { active: true, from: "09:00", to: "17:00" } } },
                caps: { max_messages_per_day: 30 }, banned_topics: ["politics"], handoff_rules: [{ trigger: "asks for legal terms", assignee_user_id: null }],
                qualification_questions: [{ key: "budget", text: "Is there a budget?", required: true }], pricing_policy: "handoff", knowledge_mode: "restrict", mode: "own",
            }).success,
        ).toBe(true);
    });
});

describe("knowledge source sets", () => {
    const row = (source_type: any, source_id: string, classification: any = "shareable", enabled = true): SourceRow => ({ source_type, source_id, classification, enabled });
    const wsSources = [row("sop_document", "w-sop"), row("doc", "w-doc", "internal"), row("faq", "w-faq"), row("file", "w-file", null)];
    const ids = (set: ReturnType<typeof resolveKnowledgeSet>) => set.map((s) => `${s.source_type}:${s.source_id}`).sort();

    it("inherit: the workspace sources only, campaign rows ignored", () => {
        const set = resolveKnowledgeSet({ mode: "inherit", workspace: wsSources, campaign: [row("doc", "c-doc")] });
        expect(ids(set)).toEqual(["doc:w-doc", "faq:w-faq", "file:w-file", "sop_document:w-sop"]);
    });
    it("extend: workspace plus campaign; a disabled campaign row switches a workspace source off", () => {
        const set = resolveKnowledgeSet({ mode: "extend", workspace: wsSources, campaign: [row("doc", "c-doc"), row("sop_document", "w-sop", "shareable", false)] });
        expect(ids(set)).toEqual(["doc:c-doc", "doc:w-doc", "faq:w-faq", "file:w-file"]);
        expect(set.find((s) => s.source_id === "c-doc")!.origin).toBe("campaign");
    });
    it("restrict: only the workspace sources the campaign selected; campaign-only sources are ignored", () => {
        const set = resolveKnowledgeSet({ mode: "restrict", workspace: wsSources, campaign: [row("faq", "w-faq"), row("doc", "c-doc")] });
        expect(ids(set)).toEqual(["faq:w-faq"]);
    });
    it("replace: the campaign sources only", () => {
        const set = resolveKnowledgeSet({ mode: "replace", workspace: wsSources, campaign: [row("sop_document", "c-sop")] });
        expect(ids(set)).toEqual(["sop_document:c-sop"]);
    });
    it("replace with nothing selected is an empty set (the bot then does not know)", () => {
        expect(resolveKnowledgeSet({ mode: "replace", workspace: wsSources, campaign: [] })).toEqual([]);
    });
    it("disabled workspace sources never appear", () => {
        expect(ids(resolveKnowledgeSet({ mode: "inherit", workspace: [row("doc", "x", "shareable", false)], campaign: [] }))).toEqual([]);
    });
    it("classes: stricter wins, and an unclassified source counts as internal", () => {
        const set = resolveKnowledgeSet({ mode: "restrict", workspace: [row("doc", "d1"), row("doc", "d2"), row("doc", "d3", null)], campaign: [row("doc", "d1", "internal"), row("doc", "d2", "shareable"), row("doc", "d3", "shareable")] });
        const by = Object.fromEntries(set.map((s) => [s.source_id, s]));
        expect(by.d1!.classification).toBe("internal");
        expect(by.d2!.classification).toBe("shareable");
        expect(by.d3!.classification).toBe("internal"); // the workspace never classified it; a campaign cannot loosen that
        expect(by.d3!.classified).toBe(false);
    });
    it("the legacy SOP column is an implicit campaign source unless the campaign has a row for it", () => {
        const withLegacy = resolveKnowledgeSet({ mode: "extend", workspace: [], campaign: [], legacyDocumentId: "old" });
        expect(withLegacy).toMatchObject([{ source_id: "old", origin: "legacy", classification: "shareable" }]);
        expect(resolveKnowledgeSet({ mode: "extend", workspace: [], campaign: [row("sop_document", "old", "internal")], legacyDocumentId: "old" })[0]).toMatchObject({ origin: "campaign", classification: "internal" });
        expect(resolveKnowledgeSet({ mode: "extend", workspace: [], campaign: [row("sop_document", "old", "shareable", false)], legacyDocumentId: "old" })).toEqual([]);
        expect(resolveKnowledgeSet({ mode: "inherit", workspace: [], campaign: [], legacyDocumentId: "old" })).toEqual([]);
        expect(resolveKnowledgeSet({ mode: "replace", workspace: wsSources, campaign: [], legacyDocumentId: "old" }).map((s) => s.source_id)).toEqual(["old"]);
    });
});
