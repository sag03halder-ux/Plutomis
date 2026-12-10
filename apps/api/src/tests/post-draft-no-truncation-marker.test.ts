import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildDraftPrompt, buildDraftSystem } from "../services/ai/post-draft.js";
import { loadPostTypes } from "../services/ai/post-types.js";
import { skillBlocks } from "../services/ai/skill-rules.js";
import { readSkill } from "../services/agent/skills.js";

/**
 * hook-formulas.md is a little over the 40,000 character cap that load_skill uses. The post writer only reads named
 * sections of it, so it must see the whole file: no literal "[truncated]" in the prompt, and no rule cut off the end of
 * the last section ("Never do").
 */
describe("post draft prompts are built from the whole hook-formulas file", () => {
    it("the shipped file really is longer than the generic cap (so this test guards something)", () => {
        const f: any = readSkill("linkedin-post-writer", "../references/hook-formulas.md");
        expect(f.ok).toBe(true);
        expect(f.content).toContain("[truncated]");
    });

    it("the system prompt has no truncation marker", () => {
        expect(buildDraftSystem(null)).not.toContain("[truncated]");
        expect(buildDraftSystem({ voice_tone: "direct" })).not.toContain("[truncated]");
    });

    it("the 'Never do' section is complete: its last rule (cut off by the cap before) is present", () => {
        const sys = buildDraftSystem(null);
        expect(sys).toContain("Use F1 Anaphora to frame LinkedIn as inferior");
        expect(sys).toContain("Pair F7 Money Ledger with made-up numbers");
        expect(sys).toContain("Use F6 Comment-Gate more than once per month");
    });

    it("the user prompt and every formula section have no truncation marker", () => {
        const types: any = loadPostTypes();
        for (const f of types.formulas) {
            expect(f.section, f.code).not.toContain("[truncated]");
            expect(buildDraftPrompt({ topic: "x", formulaCode: f.code }), f.code).not.toContain("[truncated]");
        }
    });

    it("the shared voice-rule blocks have no truncation marker", () => {
        for (const kind of ["post", "comment", "edit", "humanize"]) expect(skillBlocks(kind), kind).not.toContain("[truncated]");
    });
});

describe("readSkill untruncated option", () => {
    const root = mkdtempSync(path.join(tmpdir(), "skills-full-"));
    const dir = path.join(root, "bundle", "skills", "demo");
    mkdirSync(path.join(dir, "references"), { recursive: true });
    writeFileSync(path.join(dir, "SKILL.md"), `---\nname: demo\ndescription: demo\n---\n# Demo\n`);
    writeFileSync(path.join(dir, "references", "big.md"), "x".repeat(40_013));

    it("keeps the generic cap by default (load_skill is unchanged)", () => {
        const r: any = readSkill("demo", "references/big.md", root);
        expect(r.content.length).toBe(40_000 + "\n\n[truncated]".length);
        expect(r.content.endsWith("[truncated]")).toBe(true);
    });
    it("returns the whole file when asked", () => {
        const r: any = readSkill("demo", "references/big.md", root, { untruncated: true });
        expect(r.content.length).toBe(40_013);
        expect(r.content).not.toContain("[truncated]");
    });
    it("cleanup", () => rmSync(root, { recursive: true, force: true }));
});
