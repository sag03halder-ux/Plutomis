/**
 * The lead score, as the scoring service computes it: four parts that add up to a total out of 100.
 *   profile fit 0-30 + engagement 0-30 + activity 0-20 + intent 0-20 = 0-100
 * and a grade from the total: elite 80+, hot 60+, warm 40+, cold below 40 (api-server/src/services/calculate-lead-score.service.ts).
 */

export interface ScorePart {
  key: "profile_score" | "engagement_score" | "activity_score" | "intent_score";
  label: string;
  max: number;
  /** What earns points, in plain words. */
  hint: string;
  /** Tailwind classes for the bar. */
  bar: string;
}

export const SCORE_PARTS: ScorePart[] = [
  { key: "profile_score", label: "Profile fit", max: 30, hint: "Photo, experience, endorsed skills, open profile, a relevant headline", bar: "bg-blue-500" },
  { key: "engagement_score", label: "Engagement", max: 30, hint: "Accepted your invite, replied, opened your messages", bar: "bg-violet-500" },
  { key: "activity_score", label: "Activity", max: 20, hint: "Posts and comments on LinkedIn in the last days", bar: "bg-amber-500" },
  { key: "intent_score", label: "Intent", max: 20, hint: "Reactions and comments that show interest", bar: "bg-emerald-500" },
];

/** 30 + 30 + 20 + 20. */
export const SCORE_MAX = SCORE_PARTS.reduce((sum, p) => sum + p.max, 0);

export interface ScoreGrade {
  key: "elite" | "hot" | "warm" | "cold";
  label: string;
  /** The lowest total that earns this grade. */
  min: number;
  /** Tailwind classes for a chip. */
  tone: string;
}

/** Best first. */
export const SCORE_GRADES: ScoreGrade[] = [
  { key: "elite", label: "Elite", min: 80, tone: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  { key: "hot", label: "Hot", min: 60, tone: "bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300" },
  { key: "warm", label: "Warm", min: 40, tone: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
  { key: "cold", label: "Cold", min: 0, tone: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300" },
];

export function gradeForScore(total: number): ScoreGrade {
  return SCORE_GRADES.find((g) => total >= g.min) ?? SCORE_GRADES[SCORE_GRADES.length - 1];
}

/** The grade the server stored ("hot"), or the one the total earns when it is missing or unknown. */
export function resolveGrade(grade: unknown, total: number): ScoreGrade {
  const key = String(grade ?? "").toLowerCase();
  return SCORE_GRADES.find((g) => g.key === key) ?? gradeForScore(total);
}

export interface ScoreBreakdown {
  /** Out of SCORE_MAX. */
  total: number;
  grade: ScoreGrade;
  parts: Array<ScorePart & { value: number; percent: number }>;
}

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/**
 * The parts of a score-details / lead_scores row. Each part is clamped to its own maximum; the total is the stored one
 * when there is one, otherwise the sum of the parts. Returns null when there is nothing to show.
 */
export function scoreBreakdown(row: Record<string, any> | null | undefined): ScoreBreakdown | null {
  if (!row) return null;
  const parts = SCORE_PARTS.map((p) => {
    const raw = Number(row[p.key]);
    const value = Number.isFinite(raw) ? clamp(Math.round(raw), 0, p.max) : 0;
    return { ...p, value, percent: Math.round((value / p.max) * 100) };
  });
  const hasAnyPart = SCORE_PARTS.some((p) => Number.isFinite(Number(row[p.key])) && row[p.key] !== null);
  const storedTotal = Number(row.total_score);
  if (!hasAnyPart && !Number.isFinite(storedTotal)) return null;
  const sum = parts.reduce((s, p) => s + p.value, 0);
  const total = Number.isFinite(storedTotal) && row.total_score !== null ? clamp(Math.round(storedTotal), 0, SCORE_MAX) : sum;
  return { total, grade: resolveGrade(row.score_grade, total), parts };
}
