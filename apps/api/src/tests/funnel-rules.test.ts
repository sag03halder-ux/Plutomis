/**
 * The safe rule language of custom funnel steps (phase F4): every rule type compiles to fixed SQL text with bound parameters,
 * hostile strings are inert (rejected by the whitelists, or bound and never part of the SQL text), limits hold, and the step chain
 * compiles consistently (placeholders always match parameters, in textual order). No database needed.
 */
import { describe, expect, it } from "vitest";
import { allRules, chainFlag, chainSql, compileSteps, nextAvailable, ruleColumns, stepStateSql } from "../services/funnel/custom-chain.js";
import { MAX_STEPS, MIN_STEPS, definitionSchema, exportSchema, type Definition } from "../services/funnel/definition.js";
import {
    BOOKING_OUTCOMES, BOOKING_STATUSES, BOT_STATES, COMPANY_SIZES, DEAL_STATUSES, LEAD_STATUS_VALUES, MAX_IDS, MAX_RULES_PER_STEP, MAX_VALUES, RULE_TYPES, compileRule, compileRules, ruleSchema,
    type Refs, type Rule,
} from "../services/funnel/rules.js";

const refs: Refs = { campaigns: new Map([["camp-sheet", { lead_sheet_id: "sheet-1" }], ["camp-plain", { lead_sheet_id: null }]]) };
const cx = { alias: "l", refs };
const qmarks = (sql: string) => (sql.match(/\?/g) ?? []).length;

/** One valid example of every rule type. */
const SAMPLE: Record<string, Rule> = {
    lead_status: { type: "lead_status", values: ["replied", "ignored"] },
    connection_state: { type: "connection_state", value: "request_pending" },
    replied: { type: "replied", value: true },
    email_present: { type: "email_present", value: true },
    company_size: { type: "company_size", values: ["11-50", "10001+"] },
    industry: { type: "industry", op: "is_one_of", values: ["Software", "Banking"] },
    campaign: { type: "campaign", ids: ["camp-sheet", "camp-plain"] },
    lead_sheet: { type: "lead_sheet", ids: ["sheet-1", "sheet-2"] },
    tag: { type: "tag", ids: ["tag-1"] },
    deal_stage: { type: "deal_stage", ids: ["stage-1"] },
    deal_status: { type: "deal_status", values: ["won"] },
    booking_status: { type: "booking_status", values: ["confirmed", "completed"] },
    booking_outcome: { type: "booking_outcome", values: ["held"] },
    bot_state: { type: "bot_state", values: ["scheduling", "booked"] },
    within_days_of_previous: { type: "within_days_of_previous", op: "within", days: 7 },
};

describe("every rule type compiles to fixed text with bound parameters", () => {
    it("covers the whole closed set", () => {
        expect(Object.keys(SAMPLE).sort()).toEqual([...RULE_TYPES].sort());
    });
    for (const type of RULE_TYPES) {
        it(`${type}: valid, placeholders match parameters, never NULL`, () => {
            const rule = ruleSchema.parse(SAMPLE[type]);
            const out = compileRule(rule, { ...cx, stage: "replied", previousStage: "accepted" });
            expect(qmarks(out.sql)).toBe(out.params.length);
            expect(out.sql).toMatch(/^\(COALESCE\(\(.*\), 0\) = 1\)$/s);
            // is not: the same expression with the opposite truth value
            const not = compileRule({ ...rule, negate: true } as Rule, { ...cx, stage: "replied", previousStage: "accepted" });
            expect(not.sql).toMatch(/= 0\)$/);
            expect(not.params).toEqual(out.params);
        });
    }
    it("a campaign with a lead sheet means that sheet's leads, otherwise leads.campaign_id (the Outreach rule)", () => {
        const out = compileRule({ type: "campaign", ids: ["camp-sheet", "camp-plain"] }, cx);
        expect(out.params).toEqual(["sheet-1", "camp-plain"]);
        expect(out.sql).toContain("l.lead_sheet_id = ?");
        expect(out.sql).toContain("l.campaign_id = ?");
    });
    it("every table other than leads is read through the lead's own workspace", () => {
        for (const type of ["email_present", "company_size", "industry", "tag", "deal_stage", "deal_status", "booking_status", "booking_outcome", "bot_state"] as const) {
            const sql = compileRule(SAMPLE[type] as Rule, cx).sql;
            const joined = sql.match(/FROM (people|companies|entity_tags|deals|bookings|bot_conversation_state)\b[^()]*?(WHERE|JOIN)/gs) ?? [];
            expect(joined.length, type).toBeGreaterThan(0);
            expect(sql, type).toMatch(/workspace_id = l\.workspace_id/);
        }
    });
    it("works on any lead alias", () => {
        const out = compileRule({ type: "bot_state", values: ["booked"] }, { alias: "lead_x", refs });
        expect(out.sql).toContain("lead_x.workspace_id");
        expect(out.sql).not.toMatch(/\bl\.(id|workspace_id)/);
    });
    it("match any joins with OR, match all with AND, no rules is no condition", () => {
        const rules = [SAMPLE.replied!, SAMPLE.email_present!];
        expect(compileRules(rules, "any", cx)!.sql).toContain(" OR ");
        expect(compileRules(rules, "all", cx)!.sql).toContain(" AND ");
        expect(compileRules([], "all", cx)).toBeNull();
    });
    it("the timing rule needs a stage on both steps", () => {
        expect(() => compileRule(SAMPLE.within_days_of_previous!, cx)).toThrow();
        const within = compileRule({ type: "within_days_of_previous", op: "within", days: 3 }, { ...cx, stage: "accepted", previousStage: "request_sent" });
        expect(within.params).toEqual([3 * 86_400]);
        expect(within.sql).toContain("TIMESTAMPDIFF(SECOND, l.sent_date, l.accepted_date) BETWEEN 0 AND ?");
        const after = compileRule({ type: "within_days_of_previous", op: "after", days: 3 }, { ...cx, stage: "meeting_booked", previousStage: "replied" });
        expect(after.sql).toContain("> ?");
        expect(after.sql).toContain("lead_stage_events");
        expect(after.sql).toContain("x.quality = 'exact'");
    });
});

const HOSTILE = [
    "'; DROP TABLE leads; --",
    "\" OR 1=1 --",
    "x') OR ('1'='1",
    "`; SELECT SLEEP(10); #",
    "\\' OR 1=1 --",
    "%' UNION SELECT password FROM users WHERE '%'='",
    "Robert'); DELETE FROM funnels; --",
    "${process.env.SECRET}",
    "{{7*7}}",
    "\u0000'",
    "a".repeat(300),
];

describe("injection fixtures are inert", () => {
    it("ids, statuses and enum values outside the whitelists are rejected by the schema", () => {
        for (const bad of HOSTILE) {
            for (const rule of [
                { type: "lead_status", values: [bad] },
                { type: "connection_state", value: bad },
                { type: "company_size", values: [bad] },
                { type: "campaign", ids: [bad] },
                { type: "lead_sheet", ids: [bad] },
                { type: "tag", ids: [bad] },
                { type: "deal_stage", ids: [bad] },
                { type: "deal_status", values: [bad] },
                { type: "booking_status", values: [bad] },
                { type: "booking_outcome", values: [bad] },
                { type: "bot_state", values: [bad] },
                { type: "within_days_of_previous", op: bad, days: 3 },
            ]) {
                expect(ruleSchema.safeParse(rule).success, JSON.stringify(rule).slice(0, 80)).toBe(false);
            }
        }
    });
    it("free text (industry) is bound as a parameter and never appears in the SQL, with LIKE wildcards escaped", () => {
        for (const bad of HOSTILE.filter((h) => h.length <= 80)) {
            for (const op of ["is_one_of", "contains"] as const) {
                const rule = ruleSchema.parse({ type: "industry", op, values: [bad, "Software"] });
                const out = compileRule(rule, cx);
                expect(qmarks(out.sql)).toBe(out.params.length);
                expect(out.sql).not.toContain(bad);
                expect(out.sql).not.toMatch(/DROP|UNION|SLEEP|DELETE/i);
                expect(out.params.join("|")).toContain(op === "contains" ? bad.replace(/[\\%_]/g, (c) => `\\${c}`) : bad);
            }
        }
        const contains = compileRule({ type: "industry", op: "contains", values: ["100%_x\\"] }, cx);
        expect(contains.params).toEqual(["%100\\%\\_x\\\\%", "%100\\%\\_x\\\\%"]);
    });
    it("a hostile step label, funnel name or unknown key is rejected or stays data", () => {
        const base = { steps: [{ stage: "added" }, { stage: "replied", label: "x'; DROP TABLE funnels; --" }] };
        // a label is only ever text for the UI; it is not part of any SQL
        const def = definitionSchema.parse(base);
        const steps = compileSteps(def, refs, [], "l");
        expect(JSON.stringify(chainSql(steps, [], 1, "l"))).not.toContain("DROP");
        for (const extra of [{ sql: "1=1" }, { where: "1=1" }, { steps: [{ stage: "added" }, { stage: "replied" }], scope: { campaign_id: "x", raw: "1" } }]) {
            expect(definitionSchema.safeParse({ ...base, ...extra }).success).toBe(false);
        }
        expect(definitionSchema.safeParse({ steps: [{ stage: "added; DROP TABLE leads" }, { stage: "replied" }] }).success).toBe(false);
        expect(definitionSchema.safeParse({ steps: [{ stage: "added", rules: [{ type: "raw_sql", sql: "1=1" }] }, { stage: "replied" }] }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "replied", value: true, sql: "1=1" }).success).toBe(false);
    });
    it("a seeded fuzz of definitions never puts request text into SQL and always matches placeholders to parameters", () => {
        let seed = 12345;
        const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
        const pick = <T,>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]!;
        for (let round = 0; round < 300; round++) {
            const text = pick(HOSTILE).slice(0, 80);
            const steps: any[] = [];
            const count = MIN_STEPS + Math.floor(rnd() * (MAX_STEPS - MIN_STEPS + 1));
            for (let i = 0; i < count; i++) {
                const rules: any[] = [];
                const nRules = Math.floor(rnd() * 4);
                for (let r = 0; r < nRules; r++) {
                    const type = pick(RULE_TYPES.filter((t) => t !== "within_days_of_previous"));
                    const sample: any = JSON.parse(JSON.stringify(SAMPLE[type]));
                    if (type === "industry") sample.values = [text];
                    if (rnd() < 0.3) sample.negate = true;
                    rules.push(sample);
                }
                steps.push({ stage: rnd() < 0.7 || rules.length === 0 ? pick(["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied", "qualified", "meeting_booked", "meeting_held", "deal_won"]) : undefined, label: `${text}`.slice(0, 60) || "x", match: pick(["all", "any"]), rules });
            }
            const def = definitionSchema.parse({ steps, scope: {}, period: { kind: "all" } } as any satisfies Partial<Definition>);
            const ext = pick([[], ["qualified"], ["qualified", "meeting_booked", "meeting_held", "deal_won"]] as const);
            const compiled = compileSteps(def, refs, ext as any, "l");
            const k = Math.floor(rnd() * compiled.length);
            if (!compiled[k]!.available) continue;
            const inline = chainSql(compiled, ext as any, k, "l");
            expect(qmarks(inline.sql)).toBe(inline.params.length);
            const cols = ruleColumns(compiled);
            expect(qmarks(cols.sql)).toBe(cols.params.length);
            for (const s of [inline.sql, cols.sql, chainFlag(compiled, ext as any, k)]) {
                expect(s).not.toContain(text);
                expect(s).not.toMatch(/DROP TABLE|UNION SELECT|SLEEP\(|DELETE FROM/);
            }
            for (const state of ["reached", "waiting", "ended"] as const) {
                const st = stepStateSql(compiled, ext as any, k, state, "l");
                expect(qmarks(st.sql)).toBe(st.params.length);
            }
        }
    });
});

describe("limits", () => {
    const step = (stage: string) => ({ stage });
    it("2 to 10 steps", () => {
        expect(definitionSchema.safeParse({ steps: [step("added")] }).success).toBe(false);
        expect(definitionSchema.safeParse({ steps: [step("added"), step("replied")] }).success).toBe(true);
        const ten = Array.from({ length: MAX_STEPS }, () => step("replied"));
        expect(definitionSchema.safeParse({ steps: ten }).success).toBe(true);
        expect(definitionSchema.safeParse({ steps: [...ten, step("replied")] }).success).toBe(false);
    });
    it("at most 6 rules per step, 15 values and 20 ids per rule", () => {
        const rule = SAMPLE.replied!;
        expect(definitionSchema.safeParse({ steps: [{ stage: "added", rules: Array(MAX_RULES_PER_STEP).fill(rule) }, step("replied")] }).success).toBe(true);
        expect(definitionSchema.safeParse({ steps: [{ stage: "added", rules: Array(MAX_RULES_PER_STEP + 1).fill(rule) }, step("replied")] }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "lead_status", values: Array(MAX_VALUES + 1).fill("replied") }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "industry", op: "is_one_of", values: Array(MAX_VALUES + 1).fill("x") }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "industry", op: "is_one_of", values: ["x".repeat(81)] }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "tag", ids: Array.from({ length: MAX_IDS }, (_, i) => `t${i}`) }).success).toBe(true);
        expect(ruleSchema.safeParse({ type: "tag", ids: Array.from({ length: MAX_IDS + 1 }, (_, i) => `t${i}`) }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "tag", ids: [] }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "within_days_of_previous", op: "within", days: 366 }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "within_days_of_previous", op: "within", days: 0 }).success).toBe(false);
        expect(ruleSchema.safeParse({ type: "within_days_of_previous", op: "within", days: 1.5 }).success).toBe(false);
    });
    it("the whitelists are the ones the schema and the database use", () => {
        expect(LEAD_STATUS_VALUES).toEqual(expect.arrayContaining(["replied", "ignored", "profile_viewed", "connection_sent"]));
        expect(BOT_STATES).toHaveLength(12);
        expect(BOOKING_STATUSES).toContain("no_show");
        expect(BOOKING_OUTCOMES).toContain("held");
        expect(DEAL_STATUSES).toEqual(["open", "won", "lost"]);
        expect(COMPANY_SIZES[0]).toBe("1-10");
    });
    it("a step needs a stage or a rule; a step without a stage needs a name; the timing rule needs stages", () => {
        expect(definitionSchema.safeParse({ steps: [step("added"), {}] }).success).toBe(false);
        expect(definitionSchema.safeParse({ steps: [step("added"), { rules: [SAMPLE.replied] }] }).success).toBe(false);
        expect(definitionSchema.safeParse({ steps: [step("added"), { label: "Interested", rules: [SAMPLE.replied] }] }).success).toBe(true);
        const timing = SAMPLE.within_days_of_previous;
        expect(definitionSchema.safeParse({ steps: [{ stage: "added", rules: [timing] }, step("replied")] }).success).toBe(false);
        expect(definitionSchema.safeParse({ steps: [step("added"), { stage: "replied", rules: [timing] }] }).success).toBe(true);
        expect(definitionSchema.safeParse({ steps: [{ label: "x", rules: [SAMPLE.replied] }, { stage: "replied", rules: [timing] }] }).success).toBe(false);
        expect(definitionSchema.safeParse({ steps: [step("added"), { stage: "replied", rules: [timing, timing] }] }).success).toBe(false);
        expect(definitionSchema.safeParse({ steps: [step("added"), step("replied")], scope: { campaign_id: "a", lead_sheet_id: "b" } }).success).toBe(false);
    });
    it("the export file is strict", () => {
        const def = { steps: [step("added"), step("replied")] };
        expect(exportSchema.safeParse({ format: "plutomis-funnel", version: 1, name: "Reply rate", definition: def }).success).toBe(true);
        expect(exportSchema.safeParse({ format: "other", version: 1, name: "Reply rate", definition: def }).success).toBe(false);
        expect(exportSchema.safeParse({ format: "plutomis-funnel", version: 1, name: "x", definition: def }).success).toBe(false);
        expect(exportSchema.safeParse({ format: "plutomis-funnel", version: 1, name: "Reply rate", definition: def, workspace_id: "other" }).success).toBe(false);
    });
});

describe("the step chain", () => {
    const def = definitionSchema.parse({
        steps: [
            { stage: "added" },
            { stage: "accepted", rules: [{ type: "industry", op: "is_one_of", values: ["Software"] }] },
            { label: "Booked or qualified", match: "any", rules: [{ type: "booking_status", values: ["confirmed"] }, { type: "bot_state", values: ["qualifying"] }] },
            { stage: "meeting_held" },
        ],
    });
    it("a step whose stage the workspace does not track is unavailable and left out of the chain, never zero", () => {
        const steps = compileSteps(def, refs, [], "l");
        expect(steps.map((s) => s.available)).toEqual([true, true, true, false]);
        expect(steps[3]!.reason).toMatch(/meeting type/i);
        expect(nextAvailable(steps, 2)).toBeNull();
        expect(() => stepStateSql(steps, [], 3, "reached", "l")).toThrow(/not tracked/);
        expect(() => stepStateSql(steps, [], 2, "moved_on", "l")).toThrow(/Nothing after/);
        expect(() => stepStateSql(steps, [], 9, "reached", "l")).toThrow(/no such step/);
        const tracked = compileSteps(def, refs, ["meeting_booked", "meeting_held"], "l");
        expect(tracked[3]!.available).toBe(true);
        expect(nextAvailable(tracked, 2)).toBe(3);
    });
    it("a later step contains the conditions of every earlier one", () => {
        const steps = compileSteps(def, refs, [], "l");
        const c1 = chainSql(steps, [], 1, "l");
        const c2 = chainSql(steps, [], 2, "l");
        expect(c2.sql.startsWith(c1.sql.slice(0, -1))).toBe(true);
        expect(c2.params.slice(0, c1.params.length)).toEqual(c1.params);
        expect(c2.params).toEqual(["Software", "Software", "confirmed", "qualifying"]);
    });
    it("moved on, ended and waiting use the next available step and the dead-end statuses", () => {
        const steps = compileSteps(def, refs, [], "l");
        const moved = stepStateSql(steps, [], 1, "moved_on", "l");
        const ended = stepStateSql(steps, [], 1, "ended", "l");
        const waiting = stepStateSql(steps, [], 1, "waiting", "l");
        expect(qmarks(moved.sql)).toBe(moved.params.length);
        expect(ended.sql).toContain("'withdrawn'");
        expect(waiting.sql).toContain("NOT COALESCE(l.status, 'pending') IN");
        expect(ended.sql).toContain("NOT (");
    });
    it("collects every rule for the id lookup", () => {
        expect(allRules(def).map((r) => r.type)).toEqual(["industry", "booking_status", "bot_state"]);
    });
});
