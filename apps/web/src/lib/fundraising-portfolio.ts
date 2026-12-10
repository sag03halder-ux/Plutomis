/**
 * Pure helpers for the Portfolio tab: labels, the comparison of what a fund says it backs with what it did, and the founder exports.
 * No React and no network, so they are unit tested directly.
 */
import type { Focus, FocusTally, OutreachFounder } from "@/lib/api/fundraising-portfolio-api";
import { safeExternalUrl } from "@/lib/safe-link";

export const SECTOR_LABELS: Record<string, string> = {
  b2b_saas: "B2B SaaS", ai: "AI", fintech: "Fintech", consumer: "Consumer", d2c: "D2C", healthtech: "Healthtech", edtech: "Edtech", deeptech: "Deeptech",
  climate: "Climate", enterprise: "Enterprise", logistics: "Logistics", agritech: "Agritech", web3: "Web3", gaming: "Gaming", mobility: "Mobility", generalist: "Generalist",
};
export const STAGE_LABELS: Record<string, string> = { pre_seed: "Pre-seed", seed: "Seed", series_a: "Series A", series_b: "Series B", growth: "Growth" };

/** A readable label for a key, falling back to the key itself with underscores as spaces (a new vocabulary entry never shows as blank). */
export const labelOf = (labels: Record<string, string>, key: string): string => labels[key] ?? key.replace(/_/g, " ");

/** Fewer labelled deals than this and the screen says the picture is thin. */
export const THIN_SAMPLE = 5;

export interface FocusRow {
  key: string;
  label: string;
  /** Deals with this label over the whole portfolio. */
  count: number;
  /** Share of the labelled deals over the whole portfolio, 0 to 1. */
  share: number;
  /** Share over the last 3 years, 0 to 1 (0 when there were no labelled deals then). */
  recentShare: number;
  recentCount: number;
  /** The fund's stated thesis lists this key. */
  stated: boolean;
}

/**
 * What the fund really backed, side by side with what it says. One row per key that either appears in the deals or is stated; rows with deals come first
 * (most deals first), then stated keys with no deals ("says X, no deal on file"), so a gap between the thesis and the portfolio is visible.
 */
export function compareFocus(all: FocusTally[], recent: FocusTally[], stated: string[], labels: Record<string, string>): FocusRow[] {
  const statedSet = new Set(stated.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const recentBy = new Map(recent.map((t) => [t.key, t]));
  const rows: FocusRow[] = all.map((t) => ({
    key: t.key, label: labelOf(labels, t.key), count: t.count, share: t.share,
    recentShare: recentBy.get(t.key)?.share ?? 0, recentCount: recentBy.get(t.key)?.count ?? 0, stated: statedSet.has(t.key),
  }));
  for (const key of statedSet) {
    if (!rows.some((r) => r.key === key)) rows.push({ key, label: labelOf(labels, key), count: 0, share: 0, recentShare: 0, recentCount: 0, stated: true });
  }
  return rows.sort((a, b) => b.count - a.count || Number(b.stated) - Number(a.stated) || a.label.localeCompare(b.label));
}

export const labelled = (f: Focus, kind: "sectors" | "stages"): number => f[kind].reduce((n, t) => n + t.count, 0);

export const percent = (share: number): string => `${Math.round(share * 100)}%`;

/** "18 deals" / "1 deal". */
export const dealsText = (n: number): string => `${n} ${n === 1 ? "deal" : "deals"}`;

/** One sentence that names the biggest label, or null with nothing labelled. */
export function topLine(f: Focus, kind: "sectors" | "stages", labels: Record<string, string>): string | null {
  const top = f[kind][0];
  if (!top) return null;
  const total = labelled(f, kind);
  return `${labelOf(labels, top.key)} is the most common, ${top.count} of ${total} labelled ${total === 1 ? "deal" : "deals"} (${percent(top.share)}).`;
}

/** The LinkedIn links of the founders that have one, one per line, each once. */
export function founderLinkList(founders: OutreachFounder[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of founders) {
    if (!f.linkedin_url || seen.has(f.linkedin_url)) continue;
    seen.add(f.linkedin_url);
    out.push(f.linkedin_url);
  }
  return out.join("\n");
}

/** A CSV cell: quoted when needed, and a leading = + - @ (or tab or return) is neutralised so a spreadsheet never runs it as a formula. */
export function csvCell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const FOUNDER_CSV_HEADER = "name,linkedin_url,company,year,fund";

/** Every founder as a CSV (a missing LinkedIn link or year is a blank cell), ready for a spreadsheet or a lead import. */
export function foundersCsv(founders: OutreachFounder[], fundName: string): string {
  const lines = founders.map((f) => [f.name, f.linkedin_url, f.company, f.year, fundName].map(csvCell).join(","));
  return [FOUNDER_CSV_HEADER, ...lines].join("\n") + "\n";
}

export function founderCsvFilename(fundSlug: string, now = new Date()): string {
  const slug = fundSlug.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "fund";
  return `${slug}-portfolio-founders-${now.toISOString().slice(0, 10)}.csv`;
}

/** The heading of the group of deals whose source states no year. */
export const YEAR_NOT_STATED = "Year not stated";

/** "2024" or "Year not stated". */
export const yearLabel = (year: number | null): string => (year === null ? YEAR_NOT_STATED : String(year));

/** Shows an http(s) link or nothing: a stored value that is not a web link is never put in an href. */
export function safeHref(url: string | null | undefined): string | null {
  return safeExternalUrl(url);
}
