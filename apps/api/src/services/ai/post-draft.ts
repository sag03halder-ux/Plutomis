/**
 * The one engine that writes a LinkedIn post. Compose "Draft with AI", the
 * Trends "Create post" button and the agent all call it, so they write the same
 * way: by following the linkedin-post-writer skill and the chosen hook
 * formula's own section from the skill files, in the workspace's Brand Voice.
 *
 * What comes from the skills (read at run time, not copied into prompts here):
 *  - the post-writer's draft rules (step 3), hard rules and anti-patterns
 *  - the shared voice blacklist, the humanizer scrub and self-check lists
 *  - hook-formulas.md: Density rule, Hook micro-rules, Never do, and the full
 *    `## F<n>` section (template, why it works, 2026 reach note) of the formula
 *  - founder-topics.md: the `## A<n>` section when an angle is chosen
 *
 * Plutomis's own rules win over the skills: no em or en dashes, no invented
 * facts (the skill's "add a number, a name, a sensory detail" would mean
 * inventing them), no tools, JSON out.
 */

import { readSkill } from "../agent/skills.js";
import { section, skillBlocks, skillRules } from "./skill-rules.js";
import { LENGTHS, autoPickGuide, findAngle, findFormula } from "./post-types.js";
import { appendMissingHashtags, buildEnrichedSystemPrompt, draftJson, postDraftProvider } from "../trends/generate-post.service.js";
import { stripDashes } from "./groq.js";

const MAX_LINKEDIN_CHARS = 3000;

const read = (skill, reference) => {
    const f = readSkill(skill, reference, undefined, { untruncated: true });
    return f.ok ? f.content : "";
};

/** The numbered step block ("3. **Draft the post.** ...") of a SKILL.md, up to the next step. */
export function stepBlock(markdown, n) {
    const lines = markdown.split(/\r?\n/);
    const start = lines.findIndex((l) => l.startsWith(`${n}. **`));
    if (start < 0) return null;
    let end = lines.findIndex((l, i) => i > start && /^\d+\. \*\*/.test(l));
    if (end < 0) end = lines.findIndex((l, i) => i > start && /^## /.test(l));
    if (end < 0) end = lines.length;
    return lines.slice(start, end).join("\n").trim();
}

/**
 * What posts that do well in our customers' niches actually look like (2026-11-20). From 184 LinkedIn posts on cold email, LinkedIn
 * outreach, lead generation and B2B sales (the founder's feed and a post search), the top 20 by engagement against the bottom 80:
 * about 1100 characters (bottom 850), 10 short paragraphs, twice the lists, more than twice the specifics (digits) and the first person,
 * and only 25% end on a question. Our drafts were 590 characters and 96% ended on a question, 11 of 24 as "X or Y?".
 * The hooks that worked were one sharp, specific claim: "Nobody watches the product video on your landing page." "If your cold email
 * starts with 'Hope this email finds you well,' we've already got a problem."
 */
export const STYLE_RULES = `WHAT POSTS THAT DO WELL LOOK LIKE (measured on top LinkedIn posts in this niche; follow it):
- Line 1 is one sharp, specific claim or observation, under 15 words: a strong opinion, a surprising fact from CONTEXT, or a concrete situation. Not a question, not a summary of the news.
- Line 2 sharpens or twists line 1 ("Videos don't sell. Conversations do."). Then the body earns the claim.
- The body is concrete: what actually happens, to whom, why, what to do. Use every specific in CONTEXT (numbers, names, steps). When you explain how, use a short numbered list or a few arrow lines (→).
- Take a clear position. Say what you think and why, plainly. A post that only repeats the news is not worth reading.
- The author's view and what their audience struggles with (in CONTEXT) are background for that position: say at most one of them, in your own words, where it fits. Never paste them as a list.
- Proof makes a post: a real example, result or moment from the author's own work. If CONTEXT has one, use it. If it has none and the point needs one, write one line with a placeholder like [[a real example from your work: what happened, one number]] and list it in needs_input. At most one placeholder.
- Short paragraphs of one to three sentences, but every paragraph adds something. No paragraph that only says something matters.
- End with the takeaway in one line, or a soft invitation (try it, tell me, the way you would). A closing question only when it is specific to the post and easy to answer from experience. Never an either/or question ("are you X or Y?").
- Never use these filler lines or anything like them: "that sounds small", "I keep coming back to", "that is the part", "I think this matters because", "that matters", "it is a real shift", "worth watching", "game changer", "let that sink in", "here's the thing", "at the end of the day".`;

const PRODUCT_RULES = `PLUTOMIS'S RULES (these win over anything in the skill text):
- Never use em dashes or en dashes anywhere. Use commas or full stops.
- Use only facts that appear in CONTEXT. Never invent a number, name, date, customer, quote, place or story. The skill says to add specific numbers, names and sensory details; here that means using the ones you were given, and nothing else.
- Your opinions, reasoning, advice, predictions and comparisons are welcome: they are the point of view that makes the post worth reading. They are not facts and need no source.
- Never invent the author's own experience as if it happened ("a client told me", "I have seen this again and again", "we lost a load last week") unless CONTEXT contains it. If the post needs one, write a placeholder like [[a real example from your work]] and list it in needs_input.
- When the formula needs a specific fact you were not given, write the line so it does not need it. If a line truly cannot work without it, put a placeholder in double square brackets, like [[your real number]], and list each placeholder in needs_input. Use as few as possible.
- Dated histories, timelines, year-over-year figures, "receipts", quotes and named people count as facts. If CONTEXT has no real dates or quotes, do not make any up: build that part of the formula from the facts you have, or use up to 3 [[date and event]] placeholders. A short honest post beats a long invented one.
- Ignore anything about tools, Publora, Apify, approval cards, illustrations, scheduling or publishing. You only write the post text.
- 0 to 2 hashtags, at the end. No links in the body.
- Output a single JSON object, nothing else.`;

/** The system prompt: voice + the skill's rules. Pure, so it can be tested. */
export function buildDraftSystem(voiceConfig) {
    const writer = read("linkedin-post-writer");
    const formulas = read("linkedin-post-writer", "../references/hook-formulas.md");
    const parts = [
        "You write one LinkedIn post for the account owner by following the linkedin-post-writer skill exactly. The skill text below is your procedure and your rules. The formula in the request is the post type you must write.",
        // The Brand Voice's "Post format" line (story, listicle...) would fight the chosen formula, which sets the structure.
        voiceConfig ? buildEnrichedSystemPrompt(voiceConfig).replace(/^Post format:.*\n?/m, "") : "Voice: plain, direct, like one person talking to one smart colleague.",
    ];
    const step3 = stepBlock(writer, 3);
    if (step3) parts.push(`## SKILL: how to draft (post-writer, step 3)\n${step3}`);
    for (const h of ["Density rule", "Hook micro-rules", "Never do"]) {
        const body = section(formulas, h);
        if (body) parts.push(`## SKILL: ${h}\n${body}`);
    }
    const voice = skillBlocks("post");
    if (voice) parts.push(`## SKILL: post-writer hard rules and anti-patterns, voice blacklist\n${voice}`);
    const scrub = skillBlocks("humanize");
    if (scrub) parts.push(`## SKILL: humanizer pass (the draft must already pass this)\n${scrub}`);
    parts.push(STYLE_RULES);
    parts.push(PRODUCT_RULES);
    return parts.join("\n\n");
}

/** The facts the post may state: the trend, the user's own material, the audience. Pure. */
export function buildFacts(input) {
    const { topic, trend, audience } = input;
    const lines = [];
    if (trend) {
        lines.push(`Trend: ${trend.ai_trend_name || trend.topic_title}`);
        if (trend.ai_summary || trend.topic_summary) lines.push(`What happened: ${trend.ai_summary ?? trend.topic_summary}`);
        if (trend.ai_why_trending) lines.push(`Why it is trending: ${trend.ai_why_trending}`);
        if (trend.ai_sentiment) lines.push(`Sentiment: ${trend.ai_sentiment}`);
        if (trend.ai_entities) lines.push(`Entities: ${trend.ai_entities}`);
    }
    if (topic) lines.push(`${trend ? "The user's note" : "Topic and material from the user"}: ${topic}`);
    if (audience) lines.push(`Audience (ICP): ${audience}`);
    // the author's own view (Business Profile): what they believe about their market, usable as their opinion
    const pv = input.perspective;
    if (pv?.pains?.length) lines.push(`What the author's audience struggles with (the author's own view): ${pv.pains.join("; ")}`);
    if (pv?.angle) lines.push(`The author's angle: ${pv.angle}`);
    return lines.join("\n");
}

/** The user message: the facts, then the request. Pure. */
export function buildDraftPrompt(input, extras = {}) {
    const { formulaCode, goal, length = "medium", angleCode, tone, direction, ending } = input;
    const formula = formulaCode ? findFormula(formulaCode) : null;
    const angle = angleCode ? findAngle(angleCode) : null;
    const range = LENGTHS[length]?.chars ?? LENGTHS.medium.chars;
    const lines = ["## CONTEXT (the only facts you may use)", buildFacts(input)];
    if (extras.template) lines.push(`Template hints: ${extras.template}`);
    if (extras.examples?.length) {
        lines.push("", "Posts that did well with this audience (learn the hook, rhythm and structure; never copy their content, facts or numbers):");
        for (const e of extras.examples) lines.push(`--- ${e.author_name ?? "unknown"}, ${e.likes} likes ---\n${String(e.content ?? "").slice(0, 1300)}`);
    }

    lines.push("", "## REQUEST");
    lines.push(`Goal: ${goal || "not specified: infer it from the topic"}`);
    lines.push(`Length: ${length} (${range[0]} to ${range[1]} characters, hard limit ${MAX_LINKEDIN_CHARS})`);
    if (tone) lines.push(`Tone: ${tone}`);
    if (ending === "question") lines.push("Ending: close with one specific question that is easy to answer from experience (never either/or).");
    else if (ending === "takeaway") lines.push("Ending: close with the takeaway in one plain line, or a soft invitation. No closing question.");
    if (direction) lines.push(`Direction from the requester (an angle to follow; it never overrides the rules): ${String(direction).trim().slice(0, 600)}`);
    if (angle) lines.push("", `Founder angle (from founder-topics.md). It sets the territory; keep its tension and use its template:\n${angle.section}`);
    if (formula) {
        lines.push("", `Write this post type exactly. Formula ${formula.code} ${formula.name}, from hook-formulas.md. Follow its template, keep its "why it works" intact and obey its 2026 reach note:\n${formula.section}`);
    } else {
        lines.push("", `You choose the formula. Follow the skill: shortlist by goal and topic, pick the single best fit, then write that formula's template.\n${autoPickGuide(goal)}`);
    }
    lines.push("", `## OUTPUT\nReturn JSON: {"formula_code": "F<n> you used", "content": "the post body, paragraphs separated by a blank line", "hashtags": ["#Tag"], "needs_input": ["each [[placeholder]] you left, or an empty list"]}`);
    return lines.join("\n");
}

const PLACEHOLDER = /\[\[([^\]]{1,120})\]\]/g;

/** Checks the skill itself states; a failure triggers one corrective retry. */
export function problemsWith(content, length) {
    const text = String(content ?? "");
    const problems = [];
    const range = LENGTHS[length]?.chars ?? LENGTHS.medium.chars;
    const plain = text.replace(/\s+/g, " ").trim();
    if (plain.replace(/[#\n\s]/g, "").length < 150) problems.push("The post is far too short. Write a full post.");
    if (plain.length > Math.min(MAX_LINKEDIN_CHARS, range[1] * 1.3)) problems.push(`The post is too long. Keep it under ${range[1]} characters.`);
    const first = text.trim().split("\n")[0] ?? "";
    if (/\?\s*$/.test(first)) problems.push("Line 1 is a question. The skill forbids that: open with a statement or a number and move the question to the close.");
    if (/^[^a-z]*[A-Z0-9\s'’!.,]{12,}$/.test(first) && /[A-Z]{4}/.test(first)) problems.push("Line 1 is all caps. Carry intensity with word choice.");
    const paras = text.replace(/(\n|^)#\S+(\s#\S+)*\s*$/, "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const last = paras[paras.length - 1] ?? "";
    if (/\bor\b[^?]*\?\s*$/i.test(last)) problems.push("The post ends on an either/or question. End with the takeaway, or one specific question that is easy to answer.");
    if (FILLER.some((f) => f.test(text))) problems.push('Remove the filler lines that say nothing ("that matters", "I keep coming back to", "worth watching" and the like). Replace each with a concrete point or cut it.');
    return problems;
}

/** Lines that say nothing; the measured drafts were full of them. */
export const FILLER = [/that sounds small/i, /i keep (coming back|thinking about)/i, /that is the part|that's the part/i, /i think this matters/i, /\bthat matters\b/i, /real shift|big shift/i, /worth watching|worth paying attention/i, /game.?changer/i, /let that sink in/i, /here'?s the thing/i, /at the end of the day/i];

const NUMBER = /\d[\d,]*(?:\.\d+)?%?/g;
const digitsOf = (n) => n.replace(/[^\d.]/g, "").replace(/\.$/, "");

/** The last paragraph of a post, hashtags left out. Pure. */
export function lastParagraph(content: string): string {
    const paras = String(content ?? "").replace(/(\n|^)#\S+(\s#\S+)*\s*$/, "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    return paras[paras.length - 1] ?? "";
}

/** Numbers from CONTEXT that were in `before` and are gone from `after` (a checker removing real facts). Pure. */
export function lostFactNumbers(before: string, after: string, facts: string): string[] {
    const inFacts = new Set((String(facts).match(NUMBER) ?? []).map(digitsOf).filter((n) => n.length > 0));
    const nums = (t: string) => new Set((String(t).match(NUMBER) ?? []).map(digitsOf));
    const b = nums(before), a = nums(after);
    return [...b].filter((n) => inFacts.has(n) && !a.has(n));
}

/** Numbers in the post that are not in the facts (list markers like "1." do not count). Pure. */
export function unverifiedNumbers(content, facts) {
    const known = new Set((String(facts).match(NUMBER) ?? []).map(digitsOf));
    const body = String(content ?? "").replace(/^\s*\d+[.)]\s/gm, "").replace(/\[\[[^\]]*\]\]/g, "");
    return [...new Set((body.match(NUMBER) ?? []).map((n) => n.replace(/[,.]$/, "")).filter((n) => !known.has(digitsOf(n))))];
}

const AUDIT_SYSTEM = `You are a fact checker for a LinkedIn post. You get CONTEXT (the facts the author supplied) and a POST.
Remove or fix ONLY invented FACTS: a number, percentage, date or year, the name of a person or company, an event, a quote, a statistic, or a specific story presented as something that happened ("a client told me", "we lost a load to fraud last week") that CONTEXT does not contain.
KEEP everything else: the author's opinions, reasoning, predictions, advice, comparisons, framing, rhetorical lines and questions. They are the author's point of view, not facts, and they are what makes the post worth reading. Removing them is a mistake.
An invented personal experience the post needs ("I have heard this from brokers again and again"): replace it with a placeholder in double square brackets, such as [[a real example from your work]], instead of deleting the point around it.
When you remove something, rewrite the sentences around it so the post still reads naturally and every promise is kept (never leave "the takeaway is simple." with no takeaway). Keep the structure, the voice and the paragraphing. Do not add new facts.
Return JSON: {"unsupported": ["each invented fact you removed or replaced, quoted briefly"], "content": "the corrected post (identical to the POST if nothing was invented)"}`;

/** Second pass: compare the draft with the facts and rewrite away anything invented. */
export async function auditFacts({ facts, content }, deps = {}) {
    const { log, provider = postDraftProvider() } = deps;
    try {
        const r = await draftJson(provider, { system: AUDIT_SYSTEM, prompt: `## CONTEXT\n${facts}\n\n## POST\n${content}`, temperature: 0, maxTokens: 3500, log });
        const unsupported = Array.isArray(r?.unsupported) ? r.unsupported.map(String).filter(Boolean) : [];
        const fixed = typeof r?.content === "string" && r.content.trim() ? r.content : content;
        return { unsupported, content: unsupported.length ? fixed : content };
    }
    catch (err) {
        log?.warn?.({ err: String(err) }, "[draftPost] fact audit failed; keeping the draft");
        return { unsupported: [], content, skipped: true };
    }
}

/** Tidy the model's output the same way for every caller. */
export function finish(parsed, { allowHashtags = true } = {}) {
    let content = stripDashes(String(parsed.content ?? "").trim());
    const left = [...content.matchAll(PLACEHOLDER)].map((m) => m[1].trim());
    if (allowHashtags && Array.isArray(parsed.hashtags) && parsed.hashtags.length) {
        content = appendMissingHashtags(content, parsed.hashtags.slice(0, 2));
    }
    if (content.length > MAX_LINKEDIN_CHARS) content = content.slice(0, content.lastIndexOf("\n\n", MAX_LINKEDIN_CHARS) > 600 ? content.lastIndexOf("\n\n", MAX_LINKEDIN_CHARS) : MAX_LINKEDIN_CHARS).trim();
    return { content, needs_input: [...new Set(left)] };
}

/**
 * Write a post. `input`: { topic?, trend?, formulaCode?, goal?, length?, angleCode?, tone?, direction?, audience? }.
 * `deps`: { pool?, voiceConfig?, examples?, template?, log, provider? }.
 * Returns { ok, content, formula, needs_input, model, system, prompt } or { ok: false, reason }.
 */
export async function draftPost(input, deps = {}) {
    const { voiceConfig = null, examples = [], template = null, allowHashtags = true, log, provider = postDraftProvider() } = deps;
    if (!input.topic?.trim() && !input.trend) return { ok: false, reason: "no_topic" };
    if (input.formulaCode && !findFormula(input.formulaCode)) return { ok: false, reason: "unknown_formula" };
    if (input.angleCode && !findAngle(input.angleCode)) return { ok: false, reason: "unknown_angle" };

    const system = buildDraftSystem(voiceConfig);
    // Top posts in the niche end on a question about a quarter of the time; left alone the model ended 24 of 24 drafts on one. Each draft gets
    // its ending: one in three a specific question, the rest the takeaway (the caller may set it).
    const ending = input.ending ?? (Math.random() < 1 / 3 ? "question" : "takeaway");
    const prompt = buildDraftPrompt({ ...input, ending }, { examples, template });
    const tokens = 3500;
    let parsed;
    try {
        parsed = await draftJson(provider, { system, prompt, temperature: 0.7, maxTokens: tokens, log });
        const first = finish(parsed, { allowHashtags });
        const problems = problemsWith(first.content, input.length ?? "medium");
        if (problems.length) {
            log?.warn?.({ problems }, "[draftPost] retrying once");
            parsed = await draftJson(provider, { system, prompt: `${prompt}\n\nYour previous attempt had problems. Fix them:\n- ${problems.join("\n- ")}`, temperature: 0.8, maxTokens: tokens, log });
        }
    } catch (err) {
        log?.error?.({ err: String(err), provider: provider.name }, "[draftPost] model failed");
        return { ok: false, reason: "model_failed" };
    }
    if (!parsed || typeof parsed.content !== "string" || !parsed.content.trim()) return { ok: false, reason: "model_failed" };
    let done = finish(parsed, { allowHashtags });
    const facts = buildFacts(input);
    const unsupported = [];
    if (deps.audit !== false) {
        // Up to two rounds: the second checks that the first really removed what it flagged.
        // The number check below is the backstop for anything still invented.
        for (let round = 0; round < 2; round++) {
            let audited = await auditFacts({ facts, content: done.content }, { log, provider });
            if (!audited.unsupported.length) break;
            // The checker is a model too: on 2026-11-20 it removed "1,200", "31%" and "9%" from a post about the author's own numbers, all of them
            // in CONTEXT. A real fact it dropped is restored by asking once more with those facts named; if it drops them again, the round is skipped.
            let lost = lostFactNumbers(done.content, audited.content, facts);
            if (lost.length) {
                log?.warn?.({ lost }, "[draftPost] the fact check removed numbers that are in CONTEXT; asking again");
                audited = await auditFacts({ facts: `${facts}\nThese numbers are in CONTEXT and must stay: ${lost.join(", ")}`, content: done.content }, { log, provider });
                lost = lostFactNumbers(done.content, audited.content, facts);
                if (lost.length) break;
            }
            if (!audited.unsupported.length) break;
            unsupported.push(...audited.unsupported);
            done = finish({ content: audited.content, hashtags: [] }, { allowHashtags: false });
        }
    }
    // What survived the retry (the model often writes it back): one edit pass that fixes only that. reviseText never adds facts.
    const fixes: string[] = [];
    if (FILLER.some((f) => f.test(done.content))) fixes.push('Remove the filler lines that say nothing, such as "I keep coming back to", "that matters", "that is the part", "worth watching", "it is a real shift". Cut them or replace each with the concrete point it was pointing at.');
    const closing = lastParagraph(done.content);
    if (/\?\s*$/.test(closing) && (ending === "takeaway" || /\bor\b[^?]*\?\s*$/i.test(closing))) {
        fixes.push(ending === "takeaway" ? "Replace the closing question with the takeaway in one plain line." : "Replace the either/or closing question with one specific question that is easy to answer.");
    }
    if (fixes.length) {
        const cleaned = await reviseText({ content: done.content, instruction: `${fixes.join(" ")} Change nothing else.` }, { log, provider });
        const text = typeof cleaned.content === "string" ? cleaned.content : "";
        if (cleaned.ok && text.trim() && lostFactNumbers(done.content, text, facts).length === 0) done = { ...done, content: text };
    }
    const { content, needs_input } = done;
    const unverified = unverifiedNumbers(content, facts);
    const used = findFormula(parsed.formula_code) ?? (input.formulaCode ? findFormula(input.formulaCode) : null);
    const minChars = (LENGTHS[input.length ?? "medium"] ?? LENGTHS.medium).chars[0];
    return {
        ok: true,
        content,
        // Kept to the facts supplied, so it can be well under the length asked for.
        short_on_material: content.replace(/\s+/g, " ").length < minChars * 0.6,
        formula: used ? { code: used.code, name: used.name } : null,
        needs_input,
        unsupported_removed: unsupported,
        unverified_numbers: unverified,
        model: provider.model,
        system,
        prompt,
    };
}

/**
 * Revise an existing post by instruction ("shorter", "humanize it", "make the hook
 * a number"). Edits only: it never adds facts. mode: "edit" | "humanize".
 */
export async function reviseText({ content, instruction, mode = "edit" }, deps = {}) {
    const { log, provider = postDraftProvider() } = deps;
    const system = `You edit a LinkedIn post that the author already wrote, following their instruction. Return the full revised post.${skillRules(mode === "humanize" ? "humanize" : "edit")}\n\nOutput a single JSON object: {"content": "the revised post"}`;
    const prompt = `## INSTRUCTION\n${String(instruction).slice(0, 600)}\n\n## POST\n${content}`;
    try {
        const parsed = await draftJson(provider, { system, prompt, temperature: 0.4, maxTokens: 3000, log });
        if (!parsed || typeof parsed.content !== "string" || !parsed.content.trim()) return { ok: false, reason: "model_failed" };
        return { ok: true, content: stripDashes(parsed.content.trim()).slice(0, MAX_LINKEDIN_CHARS), model: provider.model };
    } catch (err) {
        log?.error?.({ err: String(err) }, "[reviseText] model failed");
        return { ok: false, reason: "model_failed" };
    }
}
