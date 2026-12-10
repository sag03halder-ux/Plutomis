/** Pure helpers of the VC funds pages: labels, cheque text, filter state in the URL. Tested. */
import type { FundFilters, FundSummary, Markable, PipelineKey } from "@/lib/api/fundraising-api";

export const STAGE_LABEL: Record<string, string> = { pre_seed: "Pre-seed", seed: "Seed", series_a: "Series A", series_b: "Series B", growth: "Growth" };
export const SECTOR_LABEL: Record<string, string> = {
  b2b_saas: "B2B SaaS", ai: "AI", fintech: "Fintech", consumer: "Consumer", d2c: "D2C", healthtech: "Healthtech", edtech: "Edtech", deeptech: "Deeptech", climate: "Climate",
  enterprise: "Enterprise", logistics: "Logistics", agritech: "Agritech", web3: "Web3", gaming: "Gaming", mobility: "Mobility", generalist: "Generalist",
};
export const FUND_TYPE_LABEL: Record<string, string> = {
  vc: "Venture capital", accelerator: "Accelerator", incubator: "Incubator", angel_network: "Angel network", corporate_vc: "Corporate VC",
  family_office: "Family office", growth_equity: "Growth equity", government: "Government programme", angel_investor: "Angel investor", other: "Other",
};
export const fundTypeLabel = (k: string) => FUND_TYPE_LABEL[k] ?? k;
export const stageLabel = (k: string) => STAGE_LABEL[k] ?? k;
export const sectorLabel = (k: string) => SECTOR_LABEL[k] ?? k;

export const CONTACT_METHOD_LABEL: Record<string, string> = { email: "Prefers email", deck: "Send a deck", intros: "Prefers warm intros" };
export const COLD_OUTREACH_LABEL: Record<string, string> = { always: "Takes cold outreach", sometimes: "Sometimes takes cold outreach", never: "No cold outreach" };

export const INVESTING_LABEL: Record<string, string> = { active: "Investing", selective: "Investing selectively", paused: "Paused", unknown: "Status not known" };

const money = (n: number) => {
  if (n >= 1_000_000) return `$${+(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${+(n / 1_000).toFixed(1)}k`;
  return `$${n}`;
};
/** "$250k to $1.5M", "From $1M", "Up to $2M", or null when the fund states no range. */
export function chequeText(min: number | null, max: number | null): string | null {
  if (min === null && max === null) return null;
  if (min !== null && max !== null) return min === max ? money(min) : `${money(min)} to ${money(max)}`;
  return min !== null ? `From ${money(min)}` : `Up to ${money(max as number)}`;
}

export const FILTER_KEYS = ["q", "stage", "sector", "fund_type", "cheque", "city"] as const;
export function filtersFromParams(sp: URLSearchParams): FundFilters {
  const f: FundFilters = {};
  for (const k of FILTER_KEYS) {
    const v = sp.get(k)?.trim();
    if (v) f[k] = v;
  }
  if (sp.get("active") === "1") f.active = true;
  if (sp.get("cold_outreach") === "1") f.cold_outreach = true;
  if (sp.get("has_email") === "1") f.has_email = true;
  return f;
}
export function paramsFromFilters(f: FundFilters): URLSearchParams {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (f[k]) p.set(k, Array.isArray(f[k]) ? (f[k] as string[]).join(",") : (f[k] as string));
  if (f.active) p.set("active", "1");
  if (f.cold_outreach) p.set("cold_outreach", "1");
  if (f.has_email) p.set("has_email", "1");
  return p;
}
/** How many filters besides the search box are on (the badge on the mobile filter toggle). */
export const activeFilterCount = (f: FundFilters) => FILTER_KEYS.filter((k) => k !== "q" && !!f[k]).length + (f.active ? 1 : 0) + (f.cold_outreach ? 1 : 0) + (f.has_email ? 1 : 0);

/** The sentence under the people count of a fund card. */
export function peopleText(f: Pick<FundSummary, "people_count" | "decision_makers">): string {
  if (!f.people_count) return "No people on file yet";
  const dm = f.decision_makers;
  return `${f.people_count} ${f.people_count === 1 ? "person" : "people"}, ${dm} ${dm === 1 ? "decision maker" : "decision makers"}`;
}

export const MARK_LABEL: Record<Markable, string> = { intro_call: "Intro call", partner_meeting: "Partner meeting", term_sheet: "Term sheet", passed: "Passed" };
export const PIPELINE_LABEL: Record<PipelineKey, string> = { added: "In your list", contacted: "Contacted", replied: "Replied", intro_call: "Intro call", partner_meeting: "Partner meeting", term_sheet: "Term sheet" };

/** "35.2%" or a dash when there is no earlier stage to compare with. */
export const rateText = (r: number | null) => (r === null ? "-" : `${r}%`);

/** "VC funds: Seed, B2B SaaS, Bengaluru" from the filters, so a saved list names itself. */
export function suggestListName(f: FundFilters): string {
  const parts = [f.stage && stageLabel(f.stage), f.sector && sectorLabel(f.sector), f.city].filter(Boolean) as string[];
  return parts.length ? `VC funds: ${parts.join(", ")}` : "VC funds";
}
