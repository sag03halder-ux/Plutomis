/** The funnel CSV: header lines, one row per step and per breakdown value, formula-safe cells (names are user text). */
import { describe, expect, it } from "vitest";
import { funnelCsv } from "../services/funnel/funnel-csv.js";

const rate = (n: number, d: number) => ({ numerator: n, denominator: d, rate: d >= 5 ? n / d : null, directional: d < 20, counts_only: d < 5 });
const result: any = {
    meta: { tz: "Europe/Berlin", anchor: "contacted_in_period", from: "2026-10-01", to: "2026-10-31", generated_at: "2026-11-01T10:00:00.000Z", total_leads: 120, scope: { campaign_id: null, lead_sheet_id: null }, funnel: { name: "x", version: 3 } },
    stages: [
        { key: "step_0", label: "=HYPERLINK(\"http://evil\",\"Open\")", tracked: true, reached: 120, implied: 0, moved_on: 80, waiting: 30, ended: 10, quality: "exact", step: rate(120, 120), overall: rate(120, 120), time_from_parent: null },
        { key: "step_1", label: "Replied, \"quoted\"", tracked: true, reached: 80, implied: 4, moved_on: null, waiting: 60, ended: 20, quality: "inferred", step: rate(80, 120), overall: rate(80, 120), time_from_parent: { n: 40, median_seconds: 7200 } },
        { key: "step_2", label: "Meeting booked", tracked: false, reason: "Create a meeting type" },
    ],
    breakdown: { dimension: "lead_sheet", rows: [{ label: "+cmd|' /C calc'!A0", leads: 60, stages: { step_0: { reached: 60, step: rate(60, 60) }, step_1: { reached: 4, step: rate(4, 60) } } }] },
};

describe("funnelCsv", () => {
    const csv = funnelCsv(result, "Reply funnel");
    const lines = csv.trimEnd().split("\r\n");
    it("says what the numbers mean before the table", () => {
        expect(lines.slice(0, 6)).toEqual(["Funnel,Reply funnel", "Scope,all leads", "Period,2026-10-01 to 2026-10-31 (leads contacted in the period)", "Time zone,Europe/Berlin", "Leads in the selection,120", "Generated at,2026-11-01T10:00:00.000Z"]);
        expect(lines[6]).toBe("");
        expect(lines[7]).toMatch(/^Step,Reached,Implied by a later step,Moved on/);
    });
    it("one row per step, with not tracked steps empty and explained, never zero", () => {
        const untracked = lines.find((l) => l.startsWith("Meeting booked"))!;
        expect(untracked).toBe("Meeting booked,,,,,,,,,,,Not tracked yet. Create a meeting type");
        const replied = lines.find((l) => l.includes("quoted"))!;
        expect(replied).toContain("80,4,,60,20,66.7,80 of 120,66.7,2,40,some leads counted without an exact date");
        expect(replied.startsWith("\"Replied, \"\"quoted\"\"\"")).toBe(true);
    });
    it("a breakdown adds one row per value and step", () => {
        expect(lines.filter((l) => l.includes("calc"))).toHaveLength(2);
        expect(lines.some((l) => l.startsWith("Breakdown by lead sheet"))).toBe(true);
    });
    it("cells that start with = + - @ never run as a formula", () => {
        for (const l of lines) for (const cell of l.split(",")) expect(cell).not.toMatch(/^"?[=+\-@](?!\d)/);
        expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m);
    });
});
