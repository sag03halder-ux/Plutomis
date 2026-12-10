/**
 * Runtime skills for the agent.
 *
 * The skill bundles (sergebulaev/linkedin-skills, vetted; see
 * .agents/skills/*) are copied into `agent-skills/` next to this package by
 * `npm run sync-agent-skills`, because the Docker build context is `v2/` and
 * cannot see the repo-root `.agents/` folder.
 *
 * Progressive disclosure: the system prompt carries only a catalog (name plus
 * one line). The model calls `load_skill` to read a skill, and may read the
 * reference files that skill cites. Only markdown inside the skills folder can
 * be read, so the model cannot use this to reach any other file.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SKILLS_DIR = process.env.AGENT_SKILLS_DIR || fileURLToPath(new URL("../../../agent-skills", import.meta.url));
const MAX_BYTES = 40_000;
const MAX_DEPTH = 3;

function frontmatter(text) {
    const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
    const field = (key) => {
        const raw = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(block)?.[1]?.trim() ?? "";
        return raw.replace(/^(["'])([\s\S]*)\1$/, "$2").replace(/\\"/g, '"');
    };
    return { name: field("name"), description: field("description") };
}

function findSkillFiles(dir, depth = 0) {
    if (depth > MAX_DEPTH) return [];
    const found = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...findSkillFiles(full, depth + 1));
        else if (entry.name === "SKILL.md" && depth > 0) found.push(full);
    }
    return found;
}

const cache = new Map();

/** Scan a skills folder: one directory per bundle, each holding skill folders with a SKILL.md. */
export function loadSkillIndex(root = SKILLS_DIR) {
    if (cache.has(root)) return cache.get(root);
    const skills = new Map();
    if (existsSync(root)) {
        for (const bundle of readdirSync(root, { withFileTypes: true })) {
            if (!bundle.isDirectory()) continue;
            const bundleDir = path.join(root, bundle.name);
            for (const file of findSkillFiles(bundleDir)) {
                const { name, description } = frontmatter(readFileSync(file, "utf8"));
                if (!name || skills.has(name)) continue;
                skills.set(name, { name, description, bundle: bundle.name, bundleDir, dir: path.dirname(file) });
            }
        }
    }
    cache.set(root, skills);
    return skills;
}

/** The catalog lines for the system prompt. Empty when no skills are installed. */
export function skillCatalog(root = SKILLS_DIR) {
    return [...loadSkillIndex(root).values()]
        .map((s) => `- ${s.name}: ${s.description.length > 240 ? s.description.slice(0, 239).trimEnd() + "…" : s.description}`)
        .join("\n");
}

function inside(parent, child) {
    return child === parent || child.startsWith(parent + path.sep);
}

/**
 * Read a skill's SKILL.md, or one markdown reference it cites. `reference` is
 * resolved against the skill folder first, then the bundle root, and must stay
 * inside the bundle.
 */
export function readSkill(name, reference, root = SKILLS_DIR, { untruncated = false } = {}) {
    const index = loadSkillIndex(root);
    const skill = index.get(String(name ?? ""));
    if (!skill) return { ok: false, error: `Unknown skill "${name}".`, available: [...index.keys()] };

    let file = path.join(skill.dir, "SKILL.md");
    if (reference) {
        const ref = String(reference);
        if (ref.includes("\0") || path.isAbsolute(ref) || !ref.toLowerCase().endsWith(".md")) {
            return { ok: false, error: "A reference must be a relative path to a .md file inside the skill." };
        }
        const bundleReal = realpathSync(skill.bundleDir);
        const candidates = [path.resolve(skill.dir, ref), path.resolve(skill.bundleDir, ref)];
        const hit = candidates.find((c) => existsSync(c) && statSync(c).isFile() && inside(bundleReal, realpathSync(c)));
        if (!hit) return { ok: false, error: `Reference "${ref}" was not found in this skill.` };
        file = hit;
    }

    const text = readFileSync(file, "utf8");
    // `untruncated` is for server code that cuts named sections out of a file (post writer, skill rules); the model-facing load_skill keeps the cap.
    const truncated = !untruncated && text.length > MAX_BYTES;
    const references = reference ? undefined : listReferences(skill);
    return {
        ok: true,
        name: skill.name,
        reference: reference ?? null,
        content: truncated ? text.slice(0, MAX_BYTES) + "\n\n[truncated]" : text,
        ...(references?.length ? { references } : {}),
    };
}

function listReferences(skill) {
    const dir = path.join(skill.dir, "references");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => `references/${f}`);
}
