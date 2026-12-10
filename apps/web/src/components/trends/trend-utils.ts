/**
 * Helpers for the Trends page: tolerant JSON parsing (the API stores arrays and
 * objects as JSON strings), score tiers, and the monitor schedule.
 */

import type { TrendingTopic, TrendMonitor } from "@/lib/api/trends-api";

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    const v = JSON.parse(value);
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export const keywordsOf = (m: TrendMonitor): string[] => parseJson<string[]>(m.keywords, []);
export const matchedKeywordsOf = (t: TrendingTopic): string[] => parseJson<string[]>(t.matched_keywords, []);

export interface TrendEntities {
  companies: string[];
  people: string[];
  products: string[];
}
export const entitiesOf = (t: TrendingTopic): TrendEntities => {
  const e = parseJson<Partial<TrendEntities>>(t.ai_entities, {});
  return { companies: e.companies ?? [], people: e.people ?? [], products: e.products ?? [] };
};

export interface TrendSource {
  source_type?: string;
  external_id?: string;
  url?: string;
}
export const sourcesOf = (t: TrendingTopic): TrendSource[] => {
  const list = parseJson<TrendSource[]>(t.cluster_external_ids, []);
  const withUrl = list.filter((s) => s && typeof s.url === "string" && /^https?:\/\//.test(s.url));
  if (withUrl.length === 0 && t.source_url && /^https?:\/\//.test(t.source_url)) {
    return [{ source_type: t.category ?? "source", url: t.source_url }];
  }
  return withUrl;
};

export const trendName = (t: TrendingTopic) => t.ai_trend_name || t.topic_title;

// ─── Signal score tiers ─────────────────────────────────────────────────────

export type ScoreTier = "strong" | "solid" | "weak";

export const scoreTier = (score: number | null): ScoreTier =>
  (score ?? 0) >= 75 ? "strong" : (score ?? 0) >= 50 ? "solid" : "weak";

export const SCORE_STYLES: Record<ScoreTier, { box: string; label: string }> = {
  strong: { box: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300", label: "Strong" },
  solid: { box: "bg-amber-500/10 text-amber-700 ring-amber-500/30 dark:text-amber-300", label: "Good" },
  weak: { box: "bg-muted text-muted-foreground ring-border", label: "Weak" },
};

export const SENTIMENT_STYLES: Record<string, { dot: string; label: string }> = {
  positive: { dot: "bg-emerald-500", label: "Positive" },
  negative: { dot: "bg-red-500", label: "Negative" },
  neutral: { dot: "bg-slate-400", label: "Neutral" },
};

// ─── Monitor schedule ───────────────────────────────────────────────────────

/** The aggregation cron (`0 *\/12 * * *`) fires at 00:00 and 12:00 UTC. */
export function nextRunUtc(now: Date = new Date()): Date {
  const next = new Date(now);
  next.setUTCMinutes(0, 0, 0);
  const h = next.getUTCHours();
  next.setUTCHours(h < 12 ? 12 : 24);
  return next;
}

export type MonitorHealth = "failed" | "ok" | "waiting" | "paused";

export function monitorHealth(m: TrendMonitor): MonitorHealth {
  if (m.enabled !== 1) return "paused";
  if (m.last_error && !m.last_error.startsWith("below min_item_count")) return "failed";
  if (!m.last_run_at) return "waiting";
  return "ok";
}

/**
 * What a monitor's `last_error` means to a person. The server writes `below min_item_count (3)` when a run found fewer matching
 * posts than the monitor needs: that is a quiet run, not a failure, and it is said in plain words. Anything else is a real error.
 */
export function monitorNote(lastError: string | null | undefined): { kind: "info" | "error"; text: string } | null {
  const raw = (lastError ?? "").trim();
  if (!raw) return null;
  const m = /^below min_item_count(?:\s*\((\d+)\))?/.exec(raw);
  if (m) {
    const need = m[1] ? Number(m[1]) : null;
    return {
      kind: "info",
      text: need
        ? `Found fewer than ${need} matching posts on the last run, so no trend was made. It tries again on the next run.`
        : "Found too few matching posts on the last run, so no trend was made. It tries again on the next run.",
    };
  }
  return { kind: "error", text: raw };
}
