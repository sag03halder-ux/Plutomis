/**
 * Honest numbers. A rate is always shown with its count ("41 of 120"), is marked directional under 20 events, and a
 * change against the previous period is shown only when both periods have enough events to compare.
 */

export const DIRECTIONAL_BELOW = 20;

export interface RateStat {
  /** Rounded percent, or null when there is nothing to divide by. */
  percent: number | null;
  numerator: number;
  denominator: number;
  /** "41 of 120", or "No data yet" when the denominator is 0. */
  detail: string;
  /** Fewer than 20 events: shown, but marked as directional only. */
  directional: boolean;
  /** Denominator is 0: show a dash and "Not enough data", never 0%. */
  empty: boolean;
}

export function rateStat(numerator: number, denominator: number): RateStat {
  const n = Math.max(0, Number(numerator) || 0);
  const d = Math.max(0, Number(denominator) || 0);
  if (d === 0) return { percent: null, numerator: n, denominator: d, detail: "No data yet", directional: false, empty: true };
  return {
    percent: Math.round((Math.min(n, d) / d) * 100),
    numerator: Math.min(n, d),
    denominator: d,
    detail: `${Math.min(n, d).toLocaleString("en-US")} of ${d.toLocaleString("en-US")}`,
    directional: d < DIRECTIONAL_BELOW,
    empty: false,
  };
}

export interface Delta {
  /** Signed difference: "+4", "-2". */
  label: string;
  direction: "up" | "down" | "flat";
}

/**
 * Change against the previous period for a count. Null (show nothing) unless both periods have at least `minEvents`
 * events; a delta on a handful of events is noise that looks like a trend.
 */
export function countDelta(current: number, previous: number | null | undefined, minEvents = DIRECTIONAL_BELOW): Delta | null {
  if (previous === null || previous === undefined) return null;
  if (current < minEvents || previous < minEvents) return null;
  const diff = current - previous;
  return { label: `${diff > 0 ? "+" : diff < 0 ? "-" : ""}${Math.abs(diff).toLocaleString("en-US")}`, direction: diff > 0 ? "up" : diff < 0 ? "down" : "flat" };
}

/** "34%" or a dash. */
export const formatPercent = (r: RateStat): string => (r.percent === null ? "-" : `${r.percent}%`);
