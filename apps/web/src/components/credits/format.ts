import type { CreditsSummary } from "@/lib/api/ai-credits-api";

export const formatCredits = (n: number | null | undefined) => (n === null || n === undefined ? "" : Math.round(n).toLocaleString("en-US"));

export function formatDate(iso: string | null | undefined, withYear = false): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Price as shown on a pack: INR with the rupee sign, USD with the dollar sign, no decimals for whole amounts. */
export function formatPrice(price: number, currency: "INR" | "USD"): string {
  const sign = currency === "INR" ? "₹" : "$";
  return `${sign}${price.toLocaleString(currency === "INR" ? "en-IN" : "en-US", { maximumFractionDigits: 2 })}`;
}

/** Share of the monthly allowance still left, 0 to 100. */
export function remainingPercent(s: Pick<CreditsSummary, "remaining" | "allowance">): number {
  if (!s.allowance || s.allowance <= 0 || s.remaining === null || s.remaining === undefined) return 0;
  return Math.max(0, Math.min(100, Math.round((s.remaining / s.allowance) * 100)));
}

export const SETTINGS_USAGE_PATH = "/settings?tab=usage";
