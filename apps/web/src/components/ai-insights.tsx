"use client";

import { Card } from "@/components/ui/card";
import { BrainIcon, ClockIcon, SunIcon } from "lucide-react";
import { PageLoader } from "@/components/PageLoader";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SendTimeSlot {
  hour: string;   // e.g. "8–9", "9–10"
  score: number;  // 0-100 response rate
}

export interface TimezoneCount {
  name: string;
  count: number;
  pct: number;
}

export interface AiInsightsProps {
  gridData?: SendTimeSlot[];   // 12 hour blocks for the heatmap
  optimalTimes?: Array<{ day: string; hour: string; responseRate: number }>;
  timezone?: string;
  timezoneCounts?: TimezoneCount[];
  isLoading?: boolean;
  /** True when the workspace has zero LinkedIn accounts AND zero campaigns. */
  insufficientData?: boolean;
}

// ─── Defaults ─────────────────────────────────────────────────────────────────
// No placeholder heatmap: invented scores looked like the customer's own data.

const defaultTimezones: TimezoneCount[] = [
  { name: "Eastern",  count: 0, pct: 0 },
  { name: "Pacific",  count: 0, pct: 0 },
  { name: "Central",  count: 0, pct: 0 },
  { name: "Mountain", count: 0, pct: 0 },
];

// Build optimal slot string from API data
function buildTopPick(
  optimalTimes?: Array<{ day: string; hour: string; responseRate: number }>,
  timezone?: string,
): string {
  if (!optimalTimes?.length) return "—";
  const slot = optimalTimes[0];
  const tz = timezone || slot.day || "EST";
  return `${slot.hour} ${tz}`;
}

function topPickConfidence(optimalTimes?: Array<{ day: string; hour: string; responseRate: number }>): number | null {
  if (!optimalTimes?.length) return null;
  return Math.round((optimalTimes[0].responseRate ?? 0) * 100);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function barColor(score: number) {
  if (score <= 0) return "bg-muted"; // no data for this hour
  if (score >= 85) return "bg-emerald-500";
  if (score >= 65) return "bg-amber-500";
  return "bg-slate-600";
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function AiInsights({
  gridData,
  optimalTimes,
  timezone,
  timezoneCounts = defaultTimezones,
  isLoading = false,
  insufficientData = false,
}: AiInsightsProps) {
  const blocks = gridData ?? [];
  const hasSendTimeData = blocks.some((b) => b.score > 0);
  const topPick = buildTopPick(optimalTimes, timezone);
  const topConfidence = topPickConfidence(optimalTimes);

  if (isLoading) return <PageLoader size="section" />;

  return (
    <Card>
      <details className="group w-full">
        {/* ── Clickable header ── */}
        <summary className="flex items-center gap-2 px-4 py-3 cursor-pointer select-none list-none hover:bg-muted/30 transition-colors rounded-t-lg">
          {/* Left: icon + title */}
          <div className="flex items-center gap-2">
            <BrainIcon className="size-4 text-primary" />
            <span className="text-sm font-semibold">AI Insights</span>
            <span className="text-xs text-muted-foreground">·</span>
            <span className="text-xs text-muted-foreground">Send timing from your own results</span>
          </div>

          {/* Right: top recommendation pill */}
          <div className="ml-auto flex items-center gap-2 mr-2">
            <span className="text-xs text-muted-foreground">Top pick:</span>
            <span className="text-xs font-bold text-amber-500">{topPick}</span>
            {topConfidence !== null && (
              <span className="text-xs text-muted-foreground/50 tabular-nums">· {topConfidence}%</span>
            )}
          </div>

          {/* Chevron — rotates on open */}
          <svg
            className="size-4 text-muted-foreground shrink-0 transition-transform group-open:rotate-180"
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </summary>

        {/* ── Expanded content ── */}
        <div className="border-t border-border/50 px-4 py-4 flex flex-col gap-5">

          {/* Insufficient data state */}
          {insufficientData ? (
            <div className="flex flex-col items-center justify-center py-6 text-center gap-3">
              <div className="size-10 rounded-full bg-blue-500/10 flex items-center justify-center">
                <BrainIcon className="size-5 text-blue-400" />
              </div>
              <div>
                <p className="text-sm font-semibold text-blue-600 dark:text-blue-400">
                  Not enough data yet
                </p>
                <p className="text-xs text-muted-foreground mt-1 max-w-xs">
                  AI Insights are generated from your outreach activity. Connect a LinkedIn account and run campaigns to unlock personalized recommendations.
                </p>
              </div>
            </div>
          ) : (

          <>
          {/* Optimal Timing — live heatmap */}
          <div>
            <div className="flex items-center gap-1.5 mb-3">
              <ClockIcon className="size-3.5 text-muted-foreground" />
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Optimal Send Timing
              </span>
              <span className="ml-2 flex items-center gap-1 text-xs text-amber-500 font-semibold">
                <SunIcon className="size-3" />
                {topPick === "—" ? "" : `Peak: ${topPick}`}
              </span>
            </div>

            {!hasSendTimeData && (
              <p className="text-xs text-muted-foreground py-2">
                No send-time data yet. This fills in once your campaigns have replies and acceptances to learn from.
              </p>
            )}

            {/* Day heatmap */}
            <div className={`flex items-center gap-px rounded overflow-hidden bg-muted ${hasSendTimeData ? "" : "hidden"}`}>
              {blocks.map((block, idx) => (
                <div
                  key={`${block.hour}-${idx}`}
                  className={`flex-1 h-6 ${barColor(block.score)} transition-colors relative group/tooltip`}
                  title={block.score > 0 ? `${block.hour}: ${block.score}%` : `${block.hour}: no data`}
                >
                  {/* Hover tooltip */}
                  <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 hidden group-hover/tooltip:block z-10">
                    <div className="bg-popover text-popover-foreground text-[10px] font-semibold px-1.5 py-0.5 rounded shadow whitespace-nowrap">
                      {block.hour} · {block.score > 0 ? `${block.score}%` : "no data"}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Legend */}
            <div className="flex items-center gap-4 mt-2 flex-wrap">
              <div className="flex items-center gap-1">
                <div className="size-2 rounded-sm bg-emerald-500" />
                <span className="text-[10px] text-muted-foreground">Best (85%+)</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="size-2 rounded-sm bg-amber-500" />
                <span className="text-[10px] text-muted-foreground">Good (65–84%)</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="size-2 rounded-sm bg-slate-600" />
                <span className="text-[10px] text-muted-foreground">Avoid (&lt;65%)</span>
              </div>

              {/* Live timezone distribution */}
              {timezoneCounts.some((tz) => tz.count > 0) && (
                <div className="ml-auto flex items-center gap-3">
                  {timezoneCounts.map((tz) => (
                    <div key={tz.name} className="flex items-center gap-1">
                      <span className="text-[10px] font-semibold text-muted-foreground">{tz.name}</span>
                      <span className="text-[10px] text-muted-foreground/60 tabular-nums">
                        {tz.count > 0 ? tz.count.toLocaleString() : "—"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          </>
          )}
        </div>
      </details>
    </Card>
  );
}
