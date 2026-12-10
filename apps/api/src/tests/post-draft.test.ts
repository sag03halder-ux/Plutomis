import { describe, it, expect, vi } from "vitest";
import { buildDraftSystem, buildDraftPrompt, buildFacts, draftPost, finish, problemsWith, stepBlock, unverifiedNumbers, reviseText } from "../services/ai/post-draft.js";
import { findFormula, findAngle } from "../services/ai/post-types.js";

const GOOD = "We replaced the take-home with a paid 2 hour working session. Time to hire went from 52 days to 31.\n\nOffer acceptance went up 9 points. Candidates said the take-home felt like free labour and they were right about that, because it asked for unpaid effort before any offer existed.\n\nWhat part of your process would you change first?";
const topic = "We replaced our take-home hiring test with a paid 2 hour working session. Time to hire went from 52 days to 31. Offer acceptance went up 9 points.";

/** A fake provider: the draft call and the audit call are told apart by the system prompt. */
function fake({ drafts, audits }: { drafts: any[]; audits: any[] }) {
  const calls: any[] = [];
  return {
    calls,
    name: "fake",
    model: "fake-model",
    chatJson: async (o: any) => {
      calls.push(o);
      const isAudit = String(o.system ?? o.prompt).includes("fact checker for a LinkedIn post");
      const next = (isAudit ? audits : drafts).shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
}
// draftPost picks each draft's ending at random (a question in one of three); these tests count model calls, so the pick is pinned to
// "question" (GOOD already ends with a specific one, so no edit pass runs). The ending tests below set their ending explicitly.
vi.spyOn(Math, "random").mockReturnValue(0.1);
const ok = (content = GOOD, extra: any = {}) => ({ formula_code: "F17", content, hashtags: [], needs_input: [], ...extra });
const clean = { unsupported: [], content: "" };

describe("the system prompt follows the skill", () => {
  const sys = buildDraftSystem(null);
  it("carries the post-writer's own draft step, hard rules, anti-patterns and the formulas file's shared rules", () => {
    expect(sys).toContain("Draft the post.");
    expect(sys).toContain("## SKILL: Density rule");
    expect(sys).toContain("## SKILL: Hook micro-rules");
    expect(sys).toContain("## SKILL: Never do");
    expect(sys).toContain("Natural rhythm, not manufactured variance");
    expect(sys).toContain("All-caps first line");
    expect(sys).toContain("leverage");
  });
  it("puts Plutomis's rules after the skill so they win, and forbids inventing facts", () => {
    expect(sys.indexOf("PLUTOMIS'S RULES")).toBeGreaterThan(sys.indexOf("## SKILL: Never do"));
    expect(sys).toContain("Never invent a number, name, date, customer, quote, place or story");
    expect(sys).toContain("Never use em dashes or en dashes");
    expect(sys).toContain("Dated histories, timelines, year-over-year figures");
  });
  it("uses the workspace Brand Voice but drops its 'Post format' line, which would fight the formula", () => {
    const withVoice = buildDraftSystem({ voice_tone: "authoritative", voice_prompt: "dry and exact", post_format: "listicle", post_style: "data_driven", forbidden_words: "synergy" });
    expect(withVoice).toContain("dry and exact");
    expect(withVoice).toContain("synergy");
    expect(withVoice).not.toMatch(/^Post format:/m);
    expect(withVoice).toMatch(/Post style: data_driven/);
  });
  it("stepBlock reads one numbered step", () => {
    expect(stepBlock("1. **A.** one\n2. **B.** two\n   more\n3. **C.** three\n\n## Next", 2)).toBe("2. **B.** two\n   more");
    expect(stepBlock("nothing", 3)).toBeNull();
  });
});

describe("the request uses the chosen type exactly", () => {
  it("includes the formula's section from the skill file verbatim", () => {
    for (const code of ["F4", "F10", "F17", "F20"]) {
      const f: any = findFormula(code);
      const p = buildDraftPrompt({ topic, formulaCode: code });
      expect(p, code).toContain(f.section);
      expect(p, code).toContain(f.template);
    }
  });
  it("includes the founder angle's section when one is chosen", () => {
    const a: any = findAngle("A9");
    expect(buildDraftPrompt({ topic, formulaCode: "F17", angleCode: "A9" })).toContain(a.section);
  });
  it("with no formula, hands the model the goal split and every formula to choose from", () => {
    const p = buildDraftPrompt({ topic, goal: "saves" });
    expect(p).toContain("You choose the formula");
    expect(p).toContain("Goal \"saves\" is earned by: F15, F7, F8, F19");
    expect(p).toContain("F20 Diverging-Curves Close");
  });
  it("states goal and length ranges, keeps facts in their own block, and the direction cannot override rules", () => {
    const p = buildDraftPrompt({ topic, goal: "comments", length: "long", direction: "for CFOs" });
    expect(p).toContain("Length: long (1500 to 1900 characters");
    expect(p).toContain("Goal: comments");
    expect(p).toContain("it never overrides the rules");
    expect(p.indexOf("## CONTEXT")).toBeLessThan(p.indexOf("## REQUEST"));
  });
  it("buildFacts: trend fields, the user's note and the audience, nothing else", () => {
    const f = buildFacts({ topic: "my note", trend: { ai_trend_name: "T", ai_summary: "S", ai_why_trending: "W" }, audience: "CFOs", direction: "secret" });
    expect(f).toContain("Trend: T");
    expect(f).toContain("The user's note: my note");
    expect(f).toContain("Audience (ICP): CFOs");
    expect(f).not.toContain("secret");
  });
});

describe("draftPost", () => {
  it("returns the post, the formula used, and runs draft then audit", async () => {
    const provider = fake({ drafts: [ok()], audits: [clean] });
    const r: any = await draftPost({ topic, formulaCode: "F17", length: "short" }, { provider });
    expect(r.ok).toBe(true);
    expect(r.formula).toEqual({ code: "F17", name: "Controlled A/B Anecdote" });
    expect(r.model).toBe("fake-model");
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1].prompt).toContain("## CONTEXT");
  });
  it("fails clearly: no topic, unknown formula, unknown angle, model error", async () => {
    expect(((await draftPost({}, { provider: fake({ drafts: [], audits: [] }) })) as any).reason).toBe("no_topic");
    expect(((await draftPost({ topic, formulaCode: "F99" }, { provider: fake({ drafts: [], audits: [] }) })) as any).reason).toBe("unknown_formula");
    expect(((await draftPost({ topic, angleCode: "A99" }, { provider: fake({ drafts: [], audits: [] }) })) as any).reason).toBe("unknown_angle");
    expect(((await draftPost({ topic }, { provider: fake({ drafts: [new Error("boom")], audits: [] }) })) as any).reason).toBe("model_failed");
    expect(((await draftPost({ topic }, { provider: fake({ drafts: [{ content: "   " }], audits: [] }) })) as any).reason).toBe("model_failed");
  });
  it("retries once with the problems named when line 1 is a question", async () => {
    const q = ok("Why do take-home tests fail?\n\n" + GOOD);
    const provider = fake({ drafts: [q, ok()], audits: [clean] });
    const r: any = await draftPost({ topic, formulaCode: "F17" }, { provider });
    expect(r.ok).toBe(true);
    expect(provider.calls[1].prompt).toContain("Line 1 is a question");
    expect(r.content.startsWith("We replaced")).toBe(true);
  });
  it("audits twice when the first audit found invented claims, and reports what it removed", async () => {
    const invented = ok("In March 2021 we started.\n\n" + GOOD);
    const provider = fake({
      drafts: [invented],
      audits: [
        { unsupported: ["In March 2021 we started"], content: "We started.\n\n" + GOOD },
        { unsupported: [], content: "" },
      ],
    });
    const r: any = await draftPost({ topic, formulaCode: "F10" }, { provider });
    expect(r.unsupported_removed).toEqual(["In March 2021 we started"]);
    expect(r.content).not.toContain("2021");
    expect(provider.calls.filter((c: any) => String(c.system).includes("fact checker for a LinkedIn post"))).toHaveLength(2);
  });
  it("still flags a number the audit let through (the backstop)", async () => {
    const provider = fake({ drafts: [ok(GOOD + "\n\nSince 2019.")], audits: [clean] });
    const r: any = await draftPost({ topic, formulaCode: "F17" }, { provider });
    expect(r.unverified_numbers).toEqual(["2019"]);
  });
  it("keeps the draft if the audit call fails", async () => {
    const provider = fake({ drafts: [ok()], audits: [new Error("down")] });
    const r: any = await draftPost({ topic, formulaCode: "F17" }, { provider });
    expect(r.ok).toBe(true);
    expect(r.content).toContain("paid 2 hour working session");
  });
  it("skips the audit when asked, and flags a post that is short on material", async () => {
    const provider = fake({ drafts: [ok("A short but fine post that states only what we know about the change we made here, in two plain sentences. It is honest and it does not pretend to know more than we do.\n\nWhat would you change first in your own process, honestly?")], audits: [] });
    const r: any = await draftPost({ topic, formulaCode: "F17", length: "long" }, { provider, audit: false });
    expect(provider.calls).toHaveLength(1);
    expect(r.short_on_material).toBe(true);
  });
  it("uses the workspace voice and its hashtag setting", async () => {
    const provider = fake({ drafts: [ok(GOOD, { hashtags: ["#Hiring", "#Recruiting", "#Jobs"] })], audits: [clean] });
    const off: any = await draftPost({ topic }, { provider, voiceConfig: { voice_prompt: "dry", voice_tone: "professional" }, allowHashtags: false });
    expect(off.content).not.toContain("#Hiring");
    expect(provider.calls[0].system).toContain("dry");
    const on: any = await draftPost({ topic }, { provider: fake({ drafts: [ok(GOOD, { hashtags: ["#Hiring", "#Recruiting", "#Jobs"] })], audits: [clean] }) });
    expect(on.content.endsWith("#Hiring #Recruiting")).toBe(true);
  });
});

describe("finish, problemsWith, unverifiedNumbers", () => {
  it("strips dashes, lists [[placeholders]], caps at 3000 characters on a paragraph break", () => {
    const f = finish({ content: "Fast — and cheap. We saw [[your number]] and [[your number]] and [[a date]]." });
    expect(f.content).not.toMatch(/[–—]/);
    expect(f.needs_input).toEqual(["your number", "a date"]);
    const long = finish({ content: Array.from({ length: 80 }, (_, i) => `Paragraph ${i} ` + "x".repeat(60)).join("\n\n") });
    expect(long.content.length).toBeLessThanOrEqual(3000);
  });
  it("problemsWith flags short, too long, question-first and all-caps openers", () => {
    expect(problemsWith("Tiny.", "medium").join()).toContain("too short");
    expect(problemsWith("x ".repeat(3000), "short").join()).toContain("too long");
    expect(problemsWith("Why does this fail?\n\n" + "x".repeat(400), "medium").join()).toContain("question");
    expect(problemsWith("THIS CHANGED EVERYTHING FOR US\n\n" + "x".repeat(400), "medium").join()).toContain("all caps");
    expect(problemsWith(GOOD, "short")).toEqual([]);
  });
  it("unverifiedNumbers ignores list markers, placeholders and numbers the facts contain", () => {
    expect(unverifiedNumbers("1. one\n2. two\n52 days to 31, 9 points, 2024 and [[1,000 users]]", "52 days 31 9 points")).toEqual(["2024"]);
    expect(unverifiedNumbers("Up 9%.", "grew 9% last month")).toEqual([]);
  });
});

describe("reviseText", () => {
  it("returns the revised text with dashes removed, using edit rules and the never-add-facts note", async () => {
    const provider: any = fake({ drafts: [{ content: "Shorter — better." }], audits: [] });
    const r: any = await reviseText({ content: "A long post.", instruction: "make it shorter" }, { provider });
    expect(r).toMatchObject({ ok: true, content: "Shorter, better." });
    expect(provider.calls[0].system).toContain("Never add facts, numbers, names");
    expect(provider.calls[0].prompt).toContain("make it shorter");
    const h: any = fake({ drafts: [{ content: "x" }], audits: [] });
    await reviseText({ content: "p", instruction: "humanize", mode: "humanize" }, { provider: h });
    expect(h.calls[0].system).toContain("SELF-CHECK");
  });
  it("reports a model failure instead of throwing", async () => {
    expect(((await reviseText({ content: "p", instruction: "x" }, { provider: fake({ drafts: [new Error("x")], audits: [] }) })) as any).ok).toBe(false);
    expect(((await reviseText({ content: "p", instruction: "x" }, { provider: fake({ drafts: [{}], audits: [] }) })) as any).ok).toBe(false);
  });
});

describe("posts worth reading (2026-11-20)", () => {
  // measured: top posts in the niche are ~1100 chars, lists, specifics, first person, 25% end on a question; ours were 590 chars, 96% questions
  it("the system prompt carries the measured style rules before Plutomis's rules, and welcomes opinions", () => {
    const sys = buildDraftSystem(null);
    expect(sys).toContain("WHAT POSTS THAT DO WELL LOOK LIKE");
    expect(sys.indexOf("WHAT POSTS THAT DO WELL LOOK LIKE")).toBeLessThan(sys.indexOf("PLUTOMIS'S RULES"));
    expect(sys).toMatch(/Never an either\/or question/);
    expect(sys).toMatch(/Your opinions, reasoning, advice, predictions and comparisons are welcome/);
    expect(sys).toMatch(/Never invent the author's own experience/);
    expect(sys).toMatch(/\[\[a real example from your work: what happened, one number\]\]/);
  });
  it("the author's perspective from the Business Profile reaches the facts as their own view", () => {
    const f = buildFacts({ topic: "x", perspective: { pains: ["Outbound gets accepted but nobody replies", "Generic AI messages kill trust"], angle: "Fewer, better messages beat volume." } } as any);
    expect(f).toContain("What the author's audience struggles with (the author's own view): Outbound gets accepted but nobody replies; Generic AI messages kill trust");
    expect(f).toContain("The author's angle: Fewer, better messages beat volume.");
    expect(buildFacts({ topic: "x" } as any)).not.toMatch(/author's angle/);
  });
  it("an either/or closing question and filler lines trigger the retry", () => {
    const body = GOOD.replace("What part of your process would you change first?", "Are you fixing hiring, or just hoping?");
    expect(problemsWith(body, "medium").join(" ")).toMatch(/either\/or question/);
    expect(problemsWith(GOOD + "\n\nThat matters more than it looks.", "medium").join(" ")).toMatch(/filler/);
    expect(problemsWith(GOOD, "medium").join(" ")).not.toMatch(/either\/or|filler/);
  });
  it("lostFactNumbers names real numbers a checker removed, and ignores invented ones", async () => {
    const { lostFactNumbers } = await import("../services/ai/post-draft.js");
    const facts = "we sent 1,200 requests. 31% accepted. 4 booked calls.";
    expect(lostFactNumbers("We sent 1,200. 31% accepted. 4 calls. Since 2019.", "We sent requests. 4 calls.", facts)).toEqual(["1200", "31"]);
    expect(lostFactNumbers("We sent 1,200. Since 2019.", "We sent 1,200.", facts)).toEqual([]);
  });
  it("a fact check that removes the author's real numbers is asked again, and its edit is not used if it does it again", async () => {
    const draft = ok(GOOD);
    const dropsNumbers = { unsupported: ["52 days to 31"], content: GOOD.replace("Time to hire went from 52 days to 31.", "Time to hire went down.") };
    const provider = fake({ drafts: [draft], audits: [dropsNumbers, dropsNumbers] });
    const r: any = await draftPost({ topic, formulaCode: "F17" }, { provider });
    expect(r.content).toContain("52 days to 31");
    const audits = provider.calls.filter((c: any) => String(c.system).includes("fact checker for a LinkedIn post"));
    expect(audits).toHaveLength(2);
    expect(String(audits[1].prompt)).toMatch(/These numbers are in CONTEXT and must stay: 52, 31/);
  });
  it("filler that survives is removed by one edit pass that keeps the facts", async () => {
    const filler = ok(GOOD + "\n\nThat is the part I keep coming back to.");
    const provider: any = fake({ drafts: [filler, filler], audits: [clean] });
    const inner = provider.chatJson;
    provider.chatJson = async (o: any) => (String(o.system).startsWith("You edit a LinkedIn post") ? (provider.calls.push(o), { content: GOOD }) : inner(o));
    const r: any = await draftPost({ topic, formulaCode: "F17" }, { provider });
    expect(r.content).not.toMatch(/keep coming back/);
    expect(r.content).toContain("52 days to 31");
  });
  it("the fact check keeps opinions: its instructions say so", () => {
    const { readFileSync } = require("node:fs");
    const { join } = require("node:path");
    const src = readFileSync(join(__dirname, "..", "services", "ai", "post-draft.ts"), "utf8");
    expect(src).toMatch(/KEEP everything else: the author's opinions, reasoning, predictions, advice/);
    expect(src).toMatch(/replace it with a placeholder in double square brackets/);
  });
});

describe("endings (2026-11-20)", () => {
  it("each draft gets an ending: a takeaway asks for no closing question, a question asks for a specific one", () => {
    expect(buildDraftPrompt({ topic, ending: "takeaway" } as any)).toMatch(/Ending: close with the takeaway in one plain line, or a soft invitation\. No closing question\./);
    expect(buildDraftPrompt({ topic, ending: "question" } as any)).toMatch(/Ending: close with one specific question .*never either\/or/);
  });
  it("a closing question left on a takeaway draft is replaced by the takeaway in the final pass", async () => {
    const provider: any = fake({ drafts: [ok(GOOD)], audits: [clean] });
    const inner = provider.chatJson;
    provider.chatJson = async (o: any) => (String(o.system).startsWith("You edit a LinkedIn post") ? (provider.calls.push(o), { content: GOOD.replace("What part of your process would you change first?", "Pay people for their time and the hiring gets faster.") }) : inner(o));
    const r: any = await draftPost({ topic, formulaCode: "F17", ending: "takeaway" } as any, { provider });
    expect(r.content).not.toMatch(/\?\s*$/);
    expect(String(provider.calls.at(-1).prompt)).toMatch(/Replace the closing question with the takeaway/);
  });
  it("lastParagraph leaves the hashtags out", async () => {
    const { lastParagraph } = await import("../services/ai/post-draft.js");
    expect(lastParagraph("One.\n\nAre you X or Y?\n\n#Outbound #B2B")).toBe("Are you X or Y?");
  });
});
