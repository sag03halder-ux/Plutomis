/**
 * What the leads of a daily ICP sheet say about the ICP once some of them have been contacted: which company sizes and industries
 * accepted more or less often than the sheet as a whole. Pure. It only speaks when there is enough to say anything.
 */

export interface OutcomeRow {
    company_headcount: number | null;
    company_industry: string | null;
    status: string | null;
}

export interface Insight {
    kind: "headcount" | "industry";
    group: string;
    contacted: number;
    rate: number;
    overall: number;
    verdict: "better" | "worse";
    text: string;
}

export const MIN_CONTACTED_OVERALL = 30;
export const MIN_CONTACTED_PER_GROUP = 8;
const MIN_RELATIVE = 0.3;
const MIN_ABSOLUTE = 0.08;
const MAX_INSIGHTS = 4;

const CONTACTED = new Set(["connection_sent", "accepted", "messaged", "replied", "completed", "withdrawn"]);
const ACCEPTED = new Set(["accepted", "messaged", "replied", "completed"]);

const BANDS: Array<[number, number, string]> = [[1, 9, "1 to 9 employees"], [10, 24, "10 to 24 employees"], [25, 49, "25 to 49 employees"], [50, 99, "50 to 99 employees"], [100, 249, "100 to 249 employees"], [250, Infinity, "250 or more employees"]];
const bandOf = (n: number | null) => (n === null || !(n > 0) ? null : BANDS.find(([lo, hi]) => n >= lo && n <= hi)?.[2] ?? null);
const percent = (x: number) => `${Math.round(x * 100)}%`;

export function icpInsights(rows: OutcomeRow[]): { enough: boolean; contacted: number; accepted: number; overall: number | null; insights: Insight[] } {
    const contactedRows = rows.filter((r) => r.status && CONTACTED.has(r.status));
    const accepted = contactedRows.filter((r) => ACCEPTED.has(r.status as string)).length;
    if (contactedRows.length < MIN_CONTACTED_OVERALL) return { enough: false, contacted: contactedRows.length, accepted, overall: null, insights: [] };
    const overall = accepted / contactedRows.length;

    const insights: Insight[] = [];
    const groups = new Map<string, { kind: Insight["kind"]; contacted: number; accepted: number }>();
    const bump = (kind: Insight["kind"], group: string | null, ok: boolean) => {
        if (!group) return;
        const key = `${kind}|${group}`;
        const g = groups.get(key) ?? { kind, contacted: 0, accepted: 0 };
        g.contacted++;
        if (ok) g.accepted++;
        groups.set(key, g);
    };
    for (const r of contactedRows) {
        const ok = ACCEPTED.has(r.status as string);
        bump("headcount", bandOf(r.company_headcount), ok);
        bump("industry", r.company_industry?.trim() || null, ok);
    }
    for (const [key, g] of groups) {
        if (g.contacted < MIN_CONTACTED_PER_GROUP) continue;
        const rate = g.accepted / g.contacted;
        const diff = rate - overall;
        const group = key.split("|").slice(1).join("|");
        if (diff >= MIN_ABSOLUTE && rate >= overall * (1 + MIN_RELATIVE)) {
            insights.push({ kind: g.kind, group, contacted: g.contacted, rate, overall, verdict: "better", text: `${group}: ${percent(rate)} accepted, against ${percent(overall)} overall (${g.contacted} contacted)` });
        } else if (-diff >= MIN_ABSOLUTE && rate <= overall * (1 - MIN_RELATIVE)) {
            insights.push({ kind: g.kind, group, contacted: g.contacted, rate, overall, verdict: "worse", text: `${group}: ${percent(rate)} accepted, against ${percent(overall)} overall (${g.contacted} contacted)` });
        }
    }
    insights.sort((a, b) => Math.abs(b.rate - b.overall) - Math.abs(a.rate - a.overall));
    return { enough: true, contacted: contactedRows.length, accepted, overall, insights: insights.slice(0, MAX_INSIGHTS) };
}
