import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadPostTypes, postOptions, findFormula, findAngle, autoPickGuide, GOALS, LENGTHS } from "../services/ai/post-types.js";
import { SKILLS_DIR } from "../services/agent/skills.js";

const formulasFile = readFileSync(path.join(SKILLS_DIR, "post-generation/references/hook-formulas.md"), "utf8");

describe("post types read from the skill files", () => {
  const t = loadPostTypes();
  it("finds all 20 hook formulas F1..F20 in order, each with a template and its full section", () => {
    expect(t.formulas.map((f: any) => f.code)).toEqual(Array.from({ length: 20 }, (_, i) => `F${i + 1}`));
    for (const f of t.formulas as any[]) {
      expect(f.name.length, f.code).toBeGreaterThan(3);
      expect(f.template.length, f.code).toBeGreaterThan(100);
      expect(f.section.startsWith(`## ${f.code} `), f.code).toBe(true);
      expect(formulasFile.includes(f.template), `${f.code} template is verbatim from the file`).toBe(true);
      expect(f.section, f.code).toContain("**Why:**");
    }
  });
  it("sections do not bleed into the next formula", () => {
    const f4: any = findFormula("f4");
    expect(f4.section).toContain("Time-Anchor Confession");
    expect(f4.section).not.toContain("## F5");
    expect(f4.section).not.toContain("Self-Proving Meta");
  });
  it("maps every goal to formulas from the skill's own split", () => {
    expect(t.goals.comments).toEqual(expect.arrayContaining(["F4", "F10", "F17"]));
    expect(t.goals.reposts).toEqual(expect.arrayContaining(["F2", "F14"]));
    expect(t.goals.likes).toEqual(expect.arrayContaining(["F11", "F13", "F16"]));
    expect(t.goals.saves).toEqual(expect.arrayContaining(["F7", "F15"]));
    expect((findFormula("F4") as any).goals).toContain("comments");
  });
  it("knows what topic each formula suits, and flags the ones the skill says to use with care", () => {
    expect((findFormula("F1") as any).best_for).toBe("Platform/category argument");
    expect((findFormula("F4") as any).caveat.length).toBeGreaterThan(20);
    expect((findFormula("F17") as any).caveat).toBe("");
  });
  it("finds the 10 founder angles with their sections", () => {
    expect(t.angles.map((a: any) => a.code)).toEqual(Array.from({ length: 10 }, (_, i) => `A${i + 1}`));
    expect((findAngle("a1") as any).name).toBe("Reprice the Category");
    expect((findAngle("A9") as any).section).toContain("Delegation Line");
  });
  it("postOptions is compact (no full sections) and lengths match the skill", () => {
    const o: any = postOptions();
    expect(o.formulas).toHaveLength(20);
    expect(JSON.stringify(o)).not.toContain("```");
    expect(o.goals.map((g: any) => g.value)).toEqual(GOALS);
    expect(LENGTHS.short.chars).toEqual([300, 500]);
    expect(LENGTHS.medium.chars).toEqual([900, 1300]);
    expect(LENGTHS.long.chars).toEqual([1500, 1900]);
    expect(readFileSync(path.join(SKILLS_DIR, "post-generation/linkedin-post-writer/SKILL.md"), "utf8")).toContain("short 300-500 / medium 900-1300 / long 1500-1900");
  });
  it("unknown codes are not found; the auto guide lists every formula and the goal's picks", () => {
    expect(findFormula("F99")).toBeNull();
    expect(findAngle("nope")).toBeNull();
    const g = autoPickGuide("comments");
    for (let i = 1; i <= 20; i++) expect(g).toContain(`F${i} `);
    expect(g).toContain("Goal \"comments\" is earned by: F4, F10");
  });
});
