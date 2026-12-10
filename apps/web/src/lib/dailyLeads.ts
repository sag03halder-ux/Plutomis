/** Small rules for showing Daily ICP leads. */

export interface BatchLead {
  id: string;
  daily_batch_date?: string | null;
}

/** The leads of the newest batch (the most recent daily_batch_date), newest batch only. A lead without a date is not part of a batch. */
export function latestBatch<T extends BatchLead>(leads: T[]): { date: string | null; leads: T[] } {
  const dates = leads.map((l) => (l.daily_batch_date ? String(l.daily_batch_date).slice(0, 10) : null)).filter((d): d is string => !!d);
  if (dates.length === 0) return { date: null, leads: [] };
  const date = dates.sort()[dates.length - 1];
  return { date, leads: leads.filter((l) => l.daily_batch_date && String(l.daily_batch_date).slice(0, 10) === date) };
}

export const INTENT_LABEL: Record<string, string> = { high: "High intent", medium: "Medium intent", low: "Low intent" };

/** Tailwind classes for the intent badge. */
export function intentClass(level: string | null | undefined): string {
  if (level === "high") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-600";
  if (level === "medium") return "border-amber-500/30 bg-amber-500/10 text-amber-600";
  return "border-border bg-secondary text-muted-foreground";
}

/** Technology names from a lead's list: the ones its job post mentions (`onWebsite` false) or the ones its own website loads (true). Null when there are none. */
export function technologyNames(list: unknown, onWebsite: boolean): string | null {
  if (!Array.isArray(list)) return null;
  const names = list.filter((t: any) => (t?.via === "website") === onWebsite).map((t: any) => t?.name).filter(Boolean);
  return names.length ? names.join(", ") : null;
}
