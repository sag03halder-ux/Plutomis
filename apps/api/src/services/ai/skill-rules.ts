/**
 * Writing rules taken from the skill files at run time, for the places that
 * call a model directly (the Feed Automation comment writer and the Compose
 * dialog). The agent reads whole skills with `load_skill`; these callers have
 * no loop, so we pull only the sections that are rules, not workflows
 * ("fetch the post with Apify", "wait for approval" do not apply here).
 *
 * Sections are found by heading text, not position, so an upstream reorder is
 * fine. A test asserts every section still exists in the shipped files, so an
 * upstream rename fails CI instead of silently dropping a rule.
 *
 * Set AI_SKILL_RULES=off to switch all of this off without a deploy.
 */

import { readSkill } from "../agent/skills.js";

const PRECEDENCE = `Plutomis's own rules come first. If anything below conflicts with them, ignore it:
- Never use em dashes or en dashes at all, even where a rule below allows a few. Use commas or full stops.
- Ignore advice about tools, publishing, scheduling, approval cards or fetching posts. You only write the text.
- Do not use the ".." pause trick.`;

const SOURCES = {
    comment: [
        { skill: "linkedin-comment-drafter", reference: "../../references/voice-rules.md", sections: ["Vocabulary blacklist", "Anti-patterns", "Algorithmic Scoring Criteria"] },
        { skill: "linkedin-comment-drafter", sections: ["Templates", "Hard rules"] },
    ],
    post: [
        { skill: "linkedin-post-writer", sections: ["Hard rules", "Anti-patterns"] },
        { skill: "linkedin-post-writer", reference: "references/voice-rules.md", sections: ["Vocabulary blacklist", "Anti-patterns"] },
    ],
    // Edits to the author's own text. No "Hard rules" (they ask for vulnerability and stakes) and
    // no checklist "ADD" section (it tells a writer to add odd numbers, names and sensory
    // details, which on an edit means inventing facts).
    edit: [
        { skill: "linkedin-post-writer", reference: "references/voice-rules.md", sections: ["Vocabulary blacklist", "Anti-patterns"] },
    ],
    humanize: [
        { skill: "linkedin-post-writer", reference: "references/humanizer-checklist.md", sections: ["SCRUB", "SELF-CHECK"] },
    ],
};

const NOTES = {
    edit: "You are editing the author's own words. Never add facts, numbers, names, quotes, stories, confessions or sensory details that are not in the text. If asked for a detail you do not have, work with what is there or say plainly what is missing.",
    humanize: "You are editing the author's own words. Remove AI tells and fix rhythm only. Never add facts, numbers, names, quotes, stories, confessions, hedges or sensory details that the author did not write. Keep every claim and the point of the post.",
};

export const RULE_KINDS = Object.keys(SOURCES);

/** The `## heading` block whose title starts with `heading`, without the heading line. */
export function section(markdown, heading) {
    const lines = markdown.split(/\r?\n/);
    const start = lines.findIndex((l) => /^## /.test(l) && l.slice(3).trim().toLowerCase().startsWith(heading.toLowerCase()));
    if (start < 0) return null;
    let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
    if (end < 0) end = lines.length;
    return lines.slice(start + 1, end).join("\n").trim();
}

const cache = new Map();

/** What is missing for a kind, so a test can fail on an upstream rename. */
export function missingSections(kind) {
    const missing = [];
    for (const src of SOURCES[kind]) {
        const file = readSkill(src.skill, src.reference, undefined, { untruncated: true });
        if (!file.ok) { missing.push(`${src.skill} ${src.reference ?? "SKILL.md"}: ${file.error}`); continue; }
        for (const h of src.sections) if (section(file.content, h) == null) missing.push(`${src.skill} ${src.reference ?? "SKILL.md"}: ## ${h}`);
    }
    return missing;
}

/** The rule sections for a kind as `### heading` blocks, without Plutomis's preface. "" when off or no skills installed. */
export function skillBlocks(kind) {
    if (process.env.AI_SKILL_RULES === "off" || !SOURCES[kind]) return "";
    const key = `blocks:${kind}`;
    if (cache.has(key)) return cache.get(key);
    const blocks = [];
    for (const src of SOURCES[kind]) {
        const file = readSkill(src.skill, src.reference, undefined, { untruncated: true });
        if (!file.ok) continue;
        for (const h of src.sections) {
            const body = section(file.content, h);
            if (body) blocks.push(`### ${h}\n${body}`);
        }
    }
    const text = blocks.join("\n\n");
    cache.set(key, text);
    return text;
}

/** Rule text for a kind ("comment" | "post" | "edit" | "humanize"); "" when off or no skills are installed. */
export function skillRules(kind) {
    const blocks = skillBlocks(kind);
    if (!blocks) return "";
    const note = NOTES[kind] ? `\n\n${NOTES[kind]}` : "";
    return `\n\nWRITING RULES (from our skill library)\n${PRECEDENCE}${note}\n\n${blocks}`;
}
