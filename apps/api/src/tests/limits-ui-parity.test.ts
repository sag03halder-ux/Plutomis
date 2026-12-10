/**
 * UI and server cannot drift: the sitev2 controls read their min, max and default from the shared registry,
 * the server builds its validators from the same registry, so the ranges are equal by construction.
 * This test locks that in: the pages import the registry and carry no numeric literal for a registered field.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIMITS } from "@plutomis/shared-constants";
import { limitInt } from "../lib/limits-zod.js";

const pages = join(__dirname, "../../../../sitev2/src/pages");
const read = (name: string) => readFileSync(join(pages, name), "utf8");

describe("sitev2 pages read the limit registry", () => {
    it("Accounts.tsx: weekly sliders take their range from the registry, with no literal 10 / 200", () => {
        const src = read("Accounts.tsx");
        expect(src).toContain('from "@plutomis/shared-constants"');
        for (const key of ["linkedin.weekly_connection_limit", "linkedin.weekly_message_limit", "linkedin.weekly_inmail_limit"]) {
            expect(src, key).toContain(key);
        }
        expect(src).not.toMatch(/min=\{10\}/);
        expect(src).not.toMatch(/max=\{200\}\s*\n\s*step/);
        expect(src).toMatch(/clampLimit\(/);
        expect(src).not.toMatch(/weekly_\w+_limit \|\| 100/);
    });
    it("Engagement settings: the daily slider takes min, max and default from the registry", () => {
        // the page moved into components/engagement and lib/engagement when Feed Automation became Engagement
        const sitev2 = join(pages, "..");
        const slider = readFileSync(join(sitev2, "components/engagement/EngagementSettings.tsx"), "utf8");
        const form = readFileSync(join(sitev2, "lib/engagement.ts"), "utf8");
        expect(form).toContain("feed.daily_interaction_limit");
        expect(slider).toContain("min={DAILY_LIMIT.min}");
        expect(slider).toContain("max={DAILY_LIMIT.max}");
        expect(slider).not.toMatch(/min=\{1\}\s*\n\s*max=\{14\}/);
        expect(form).toContain("daily_interaction_limit: DAILY_LIMIT.default");
    });
    it("ContentAutomationSetup.tsx: the comment limit input takes min and max from the registry and clamps typed input", () => {
        const src = read("ContentAutomationSetup.tsx");
        expect(src).toContain("content.daily_comment_limit");
        expect(src).toContain("min={COMMENT_LIMIT.min}");
        expect(src).toContain("max={COMMENT_LIMIT.max}");
        expect(src).toMatch(/clampLimit\(COMMENT_LIMIT_KEY/);
        expect(src).not.toMatch(/Math\.min\(14/);
    });
});

describe("the server validator accepts exactly what the UI controls can produce", () => {
    for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
        const { min, max } = LIMITS[key];
        it(`${key}: ${min} to ${max}`, () => {
            const schema = limitInt(key);
            // every value a slider or a clamped input can emit
            for (const v of [min, max, Math.round((min + max) / 2)]) expect(schema.safeParse(v).success, String(v)).toBe(true);
            // the first values outside it
            for (const v of [min - 1, max + 1]) expect(schema.safeParse(v).success, String(v)).toBe(false);
        });
    }
    it("the numbers the owner decided are the registry's", () => {
        expect([LIMITS["linkedin.weekly_connection_limit"].min, LIMITS["linkedin.weekly_connection_limit"].max]).toEqual([10, 200]);
        expect([LIMITS["feed.daily_interaction_limit"].min, LIMITS["feed.daily_interaction_limit"].max, LIMITS["feed.daily_interaction_limit"].default]).toEqual([1, 14, 10]);
        expect([LIMITS["content.daily_comment_limit"].min, LIMITS["content.daily_comment_limit"].max, LIMITS["content.daily_comment_limit"].default]).toEqual([1, 14, 10]);
    });
});
