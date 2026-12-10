/**
 * The funnel as a CSV file (phase F4): one row per stage, then (when the run had a breakdown) one row per breakdown value and stage.
 * Works for the built-in funnel and for saved funnels (both results have the same stage fields). The first lines say what the numbers
 * mean (name, scope, period, time zone, anchor, when it was generated), then a blank line, then the table. Cells go through csvCell, so a
 * value that starts with = + - @ never runs as a spreadsheet formula (a funnel name or a campaign name is user text).
 */
import { csvLine } from "../crm/outreach.service.js";

type RateLike = { numerator: number; denominator: number; rate: number | null; directional: boolean; counts_only: boolean } | null | undefined;
type StageLike = {
    key: string; label: string; tracked: boolean; reason?: string;
    reached?: number; implied?: number; moved_on?: number | null; waiting?: number; ended?: number; quality?: string;
    step?: RateLike; overall?: RateLike; time_from_parent?: { n: number; median_seconds: number | null } | null;
};
export type CsvResult = {
    meta: { tz: string; anchor: string; from: string | null; to: string | null; generated_at: string; total_leads: number; scope: { campaign_id: string | null; lead_sheet_id: string | null }; funnel?: { name: string; version: number | null } };
    stages: StageLike[];
    breakdown: { dimension: string; rows: Array<{ label: string; leads: number; stages: Record<string, { reached: number; step: RateLike }> }> } | null;
};

const pct = (r: RateLike): string => (r && r.rate !== null ? String(Math.round(r.rate * 1000) / 10) : "");
const note = (s: StageLike): string => {
    if (!s.tracked) return `Not tracked yet. ${s.reason ?? ""}`.trim();
    const parts: string[] = [];
    if (s.quality === "inferred") parts.push("some leads counted without an exact date");
    if (s.step?.directional && s.step.denominator > 0) parts.push("directional: fewer than 20 leads");
    if (s.step?.counts_only) parts.push("counts only: fewer than 5 leads");
    return parts.join("; ");
};

export function funnelCsv(result: CsvResult, title: string): string {
    const m = result.meta;
    const lines: string[] = [
        csvLine(["Funnel", title]),
        csvLine(["Scope", m.scope.campaign_id ? `campaign ${m.scope.campaign_id}` : m.scope.lead_sheet_id ? `lead sheet ${m.scope.lead_sheet_id}` : "all leads"]),
        csvLine(["Period", m.from && m.to ? `${m.from} to ${m.to} (${m.anchor === "added_in_period" ? "leads added in the period" : "leads contacted in the period"})` : "all time"]),
        csvLine(["Time zone", m.tz]),
        csvLine(["Leads in the selection", m.total_leads]),
        csvLine(["Generated at", m.generated_at]),
        "",
        csvLine(["Step", "Reached", "Implied by a later step", "Moved on", "Waiting", "Ended", "Step conversion %", "Step conversion of", "Of all leads %", "Median hours from previous step", "Median based on leads", "Note"]),
    ];
    for (const s of result.stages) {
        if (!s.tracked) { lines.push(csvLine([s.label, "", "", "", "", "", "", "", "", "", "", note(s)])); continue; }
        const t = s.time_from_parent;
        lines.push(csvLine([
            s.label, s.reached, s.implied, s.moved_on ?? "", s.waiting, s.ended, pct(s.step), s.step ? `${s.step.numerator} of ${s.step.denominator}` : "", pct(s.overall),
            t && t.median_seconds !== null ? Math.round((t.median_seconds / 3600) * 10) / 10 : "", t ? t.n : "", note(s),
        ]));
    }
    if (result.breakdown) {
        lines.push("", csvLine([`Breakdown by ${result.breakdown.dimension.replace(/_/g, " ")}`, "Leads", "Step", "Reached", "Step conversion %", "Step conversion of"]));
        const labels = new Map(result.stages.map((s) => [s.key, s.label]));
        for (const row of result.breakdown.rows) {
            for (const [key, v] of Object.entries(row.stages)) {
                lines.push(csvLine([row.label, row.leads, labels.get(key) ?? key, v.reached, pct(v.step), v.step ? `${v.step.numerator} of ${v.step.denominator}` : ""]));
            }
        }
    }
    return `${lines.join("\r\n")}\r\n`;
}
