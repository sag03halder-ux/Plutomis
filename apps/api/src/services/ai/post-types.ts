/**
 * The post types the skills define, read from the skill files at run time.
 * One source for Compose "Draft with AI" (picker + drafting), the agent's
 * list_post_options tool and the drafting engine, so they cannot drift.
 *
 *  - hook formulas F1-F20: references/hook-formulas.md (each `## F<n>` section is
 *    the formula's full template, why it works and its 2026 reach note)
 *  - goal -> formulas: linkedin-post-writer SKILL.md "Pick by goal first"
 *  - topic type -> formula: hook-formulas.md "Choosing which formula to use"
 *  - founder angles A1-A10: references/founder-topics.md
 *  - lengths: linkedin-post-writer SKILL.md step 1 (short 300-500 / medium 900-1300 / long 1500-1900)
 */

import { readSkill } from "../agent/skills.js";
import { section } from "./skill-rules.js";

export const GOALS = ["comments", "reposts", "likes", "saves"];
export const LENGTHS = {
    short: { label: "Short", chars: [300, 500] },
    medium: { label: "Medium", chars: [900, 1300] },
    long: { label: "Long", chars: [1500, 1900] },
};

const cache = {};

function read(skill, reference) {
    const f = readSkill(skill, reference, undefined, { untruncated: true });
    return f.ok ? f.content : "";
}

/** `## <code> — <name>` blocks of a markdown file, in file order. */
function blocks(markdown, codePattern) {
    const out = [];
    const re = new RegExp(`^## (${codePattern}) [\\u2014\\u2013-] (.+)$`, "gm");
    const heads = [...markdown.matchAll(re)];
    heads.forEach((m, i) => {
        const start = m.index;
        const end = i + 1 < heads.length ? heads[i + 1].index : markdown.length;
        let text = markdown.slice(start, end);
        const next = text.search(/\n## (?!(?:F|A)\d)/);
        if (next > 0) text = text.slice(0, next);
        out.push({ code: m[1], name: m[2].trim(), text: text.replace(/\n---\s*$/, "").trim() });
    });
    return out;
}

function tableRows(markdown) {
    return (markdown ?? "").split("\n").filter((l) => l.trim().startsWith("|") && !/^\|[\s:-]+\|/.test(l.trim()))
        .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
}

const codesIn = (text) => [...new Set((text.match(/\bF\d{1,2}\b/g) ?? []))];

export function loadPostTypes() {
    if (cache.value) return cache.value;
    const formulasMd = read("linkedin-post-writer", "../references/hook-formulas.md");
    const writerMd = read("linkedin-post-writer");
    const anglesMd = read("linkedin-post-writer", "references/founder-topics.md");

    const goalMap = {};
    const split = section(formulasMd, "Engagement-goal split") ?? "";
    for (const row of tableRows(split)) {
        const goal = row[0]?.replace(/\*/g, "").toLowerCase();
        if (GOALS.includes(goal)) goalMap[goal] = codesIn(row.slice(1).join(" "));
    }
    const pickByGoal = writerMd.includes("### Pick by goal first") ? writerMd.slice(writerMd.indexOf("### Pick by goal first")) : "";
    for (const row of tableRows(pickByGoal)) {
        const goal = row[0]?.toLowerCase();
        if (GOALS.includes(goal) && !goalMap[goal]?.length) goalMap[goal] = codesIn(row[1] ?? "");
    }

    const topicMap = {};
    const choose = section(formulasMd, "Choosing which formula to use") ?? "";
    for (const row of tableRows(choose)) {
        const codes = codesIn(row[1] ?? "");
        for (const code of codes) (topicMap[code] ??= []).push(row[0]);
    }

    const formulas = blocks(formulasMd, "F\\d{1,2}").map((b) => {
        const reference = (/\*\*Reference:\*\*\s*([^\n]+?)(?:\.\s*Canonical|\.$|$)/m.exec(b.text)?.[1] ?? "").replace(/\*/g, "").split(". ")[0].trim().slice(0, 80);
        const template = /```[a-z]*\n([\s\S]*?)```/.exec(b.text)?.[1]?.trim() ?? "";
        const noteHead = /\*\*2026 (?:reach note|status)([^*]*)\*\*/.exec(b.text)?.[1] ?? "";
        const note = /\*\*2026 (?:reach note|status)[^*]*\*\*\s*([\s\S]*?)(?:\n\n---|$)/.exec(b.text)?.[1]?.trim() ?? "";
        return {
            code: b.code,
            name: b.name,
            reference,
            best_for: (topicMap[b.code] ?? []).join("; "),
            goals: GOALS.filter((g) => (goalMap[g] ?? []).includes(b.code)),
            // The skill marks risky formulas "USE WITH CARE" in the note's heading.
            caveat: /USE WITH CARE|gray zone/i.test(noteHead) ? note.split(/(?<=[.:])\s/)[0].slice(0, 200) : "",
            template,
            section: b.text,
        };
    });

    const angles = blocks(anglesMd, "A\\d{1,2}").map((b) => ({
        code: b.code,
        name: b.name,
        tension: /\*\*Tension:\*\*\s*([\s\S]*?)\n\n/.exec(b.text)?.[1]?.replace(/\s+/g, " ").trim() ?? "",
        goal: /\*\*Goal:\*\*\s*([^·\n]+)/.exec(b.text)?.[1]?.trim() ?? "",
        section: b.text,
    }));

    cache.value = { formulas, angles, goals: goalMap, topics: topicMap };
    return cache.value;
}

export const findFormula = (code) => loadPostTypes().formulas.find((f) => f.code === String(code ?? "").toUpperCase()) ?? null;
export const findAngle = (code) => loadPostTypes().angles.find((a) => a.code === String(code ?? "").toUpperCase()) ?? null;

/** Compact options for the picker and the agent: no full sections. */
export function postOptions() {
    const t = loadPostTypes();
    return {
        formulas: t.formulas.map(({ code, name, reference, best_for, goals, caveat }) => ({ code, name, reference, best_for, goals, caveat })),
        goals: GOALS.map((g) => ({ value: g, formulas: t.goals[g] ?? [] })),
        lengths: Object.entries(LENGTHS).map(([value, v]) => ({ value, label: v.label, chars: v.chars })),
        angles: t.angles.map(({ code, name, tension, goal }) => ({ code, name, tension, goal })),
    };
}

/** Shortlist the model chooses from when the user picked no formula. */
export function autoPickGuide(goal) {
    const t = loadPostTypes();
    const lines = [];
    if (goal && t.goals[goal]) lines.push(`Goal "${goal}" is earned by: ${t.goals[goal].join(", ")}.`);
    lines.push("Formulas and what each is best for:");
    for (const f of t.formulas) lines.push(`- ${f.code} ${f.name}${f.best_for ? ` (best for: ${f.best_for})` : ""}${f.caveat ? ` [2026 note: ${f.caveat}]` : ""}`);
    return lines.join("\n");
}
