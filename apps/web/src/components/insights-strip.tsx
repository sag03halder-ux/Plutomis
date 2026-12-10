"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const insights = [
  { label: "Best send",  value: "9–11 AM EST",  confidence: 96, color: "bg-amber-500" },
  { label: "Msg length", value: "150–200 chars", confidence: 94, color: "bg-blue-500"  },
  { label: "Personalize", value: "+38% replies", confidence: 91, color: "bg-emerald-500" },
  { label: "Follow up", value: "3 days",         confidence: 82, color: "bg-violet-500" },
  { label: "Conn. rate", value: "67% accept",   confidence: 89, color: "bg-cyan-500"  },
  { label: "Subject",    value: "Question ?",    confidence: 76, color: "bg-rose-500"  },
];

// Full day timeline — 24h segments (shown as 12 blocks)
const timeBlocks = [
  { hour: "8–9",  score: 82 },
  { hour: "9–10", score: 96 },
  { hour: "10–11",score: 96 },
  { hour: "11–12",score: 74 },
  { hour: "12–1", score: 74 },
  { hour: "1–2",  score: 61 },
  { hour: "2–3",  score: 61 },
  { hour: "3–4",  score: 78 },
  { hour: "4–5",  score: 78 },
  { hour: "5–6",  score: 68 },
  { hour: "6–7",  score: 68 },
  { hour: "7–8",  score: 55 },
];

function barColor(score: number) {
  if (score >= 85) return "bg-emerald-500";
  if (score >= 65) return "bg-amber-500";
  return "bg-slate-600";
}

const timezones = [
  { name: "EST", count: 1240 },
  { name: "PST", count: 980  },
  { name: "CST", count: 760  },
  { name: "MST", count: 310  },
];

export function InsightsStrip() {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          AI Recommendations &amp; Send Timing
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        <div className="flex flex-col gap-3">

          {/* ── ML Insight Pills ── */}
          <div className="flex items-center gap-2 flex-wrap">
            {insights.map((insight) => (
              <div
                key={insight.label}
                className="flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/30 px-2.5 py-1 hover:bg-muted/50 transition-colors"
              >
                <span
                  className={`size-1.5 rounded-full shrink-0 ${insight.color}`}
                />
                <span className="text-[10px] text-muted-foreground">{insight.label}</span>
                <span className="text-[10px] font-semibold">{insight.value}</span>
                <span className="text-[9px] text-muted-foreground/50 tabular-nums">·{insight.confidence}%</span>
              </div>
            ))}
          </div>

          {/* ── Day Timeline ── */}
          <div className="flex items-center gap-px rounded bg-muted overflow-hidden">
            {timeBlocks.map((block) => (
              <div
                key={block.hour}
                className={`flex-1 h-5 ${barColor(block.score)} transition-colors`}
                title={`${block.hour}: ${block.score}%`}
              />
            ))}
          </div>

          {/* ── Timeline Labels + Timezones ── */}
          <div className="flex items-center justify-between gap-4">
            {/* Hour labels */}
            <div className="flex items-center gap-2 overflow-hidden">
              <span className="text-[9px] text-muted-foreground/60 shrink-0">8AM</span>
              <span className="text-[9px] text-amber-500 font-bold shrink-0">9</span>
              <span className="text-[9px] text-muted-foreground/60">·</span>
              <span className="text-[9px] text-amber-500 font-bold shrink-0">10</span>
              <span className="text-[9px] text-muted-foreground/60">·</span>
              <span className="text-[9px] text-muted-foreground/60 shrink-0">11</span>
              <span className="text-[9px] text-muted-foreground/60">···</span>
              <span className="text-[9px] text-muted-foreground/60">1PM · 3PM · 5PM · 7PM</span>
            </div>

            {/* Timezone counts */}
            <div className="flex items-center gap-2 shrink-0">
              {timezones.map((tz) => (
                <div key={tz.name} className="flex items-center gap-1">
                  <span className="text-[9px] font-semibold text-muted-foreground">{tz.name}</span>
                  <span className="text-[9px] text-muted-foreground/50 tabular-nums">{tz.count.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>

        </div>
      </CardContent>
    </Card>
  );
}
