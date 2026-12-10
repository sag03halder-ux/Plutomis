import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Info } from "lucide-react";
import type { CampaignProgress, ProgressTone } from "@/lib/campaign-progress";

export const BAR: Record<ProgressTone, string> = {
  muted: "bg-muted-foreground/30",
  blue: "bg-blue-500",
  amber: "bg-amber-500",
  green: "bg-green-500",
  pink: "bg-pink-500",
  violet: "bg-violet-500",
  teal: "bg-teal-500",
  red: "bg-red-500",
  slate: "bg-slate-400",
  orange: "bg-orange-500",
};

const fmtPercent = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;

/**
 * Where the campaign's leads are, as one bar: hover (or tab to) a coloured part to see that stage, how many leads
 * are in it and their share. All time; the time range does not apply.
 */
export default function CampaignProgressCard({
  progress,
  warm = null,
}: {
  progress: CampaignProgress;
  /** Connected leads: how many accepted or replied within the warm window and how many have cooled. */
  warm?: { warm: number; cooled: number; windowDays: number } | null;
}) {
  const { total, rows } = progress;
  const segments = rows.filter((r) => r.count > 0);

  return (
    <Card className="bg-secondary/50 border-none">
      <CardHeader className="pb-2">
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-medium text-muted-foreground">Campaign progress</CardTitle>
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" aria-label="How campaign progress is calculated" className="rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                  <Info className="w-4 h-4 text-muted-foreground/50" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="end" className="max-w-[270px] border border-border bg-popover text-popover-foreground shadow-md">
                <strong>Goal reached or completed</strong> = leads that replied or went through the whole sequence, out of the
                leads in the campaign. <strong>Ended</strong> = declined, failed, withdrawn, bounced, cancelled or archived.
                Everything else is still in progress. Ignored leads are not counted. Hover the bar for every stage.
              </TooltipContent>
            </Tooltip>
          </div>
        </TooltipProvider>
      </CardHeader>
      <CardContent>
        <div className="flex items-baseline gap-2">
          <span className="text-3xl font-bold text-foreground">{fmtPercent(progress.goalPercent)}</span>
          <span className="text-xs text-muted-foreground">goal reached or completed</span>
        </div>

        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <div className="mt-2 flex h-3 w-full gap-px overflow-hidden rounded-full bg-muted" role="group" aria-label="Leads by stage">
            {segments.map((r) => (
              <Tooltip key={r.key}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={`${BAR[r.tone]} h-full cursor-default transition-opacity hover:opacity-80 focus-visible:opacity-80 focus-visible:outline-none`}
                    style={{ flexGrow: r.count, flexBasis: 0, minWidth: 6 }}
                    aria-label={`${r.label}: ${r.count} of ${total} leads, ${fmtPercent(r.percent)}`}
                  />
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={8} className="border border-border bg-popover text-popover-foreground shadow-md">
                  <div className="flex items-center gap-1.5 text-sm font-semibold">
                    <span className={`h-2 w-2 rounded-full ${BAR[r.tone]}`} />
                    {r.label}
                  </div>
                  <div className="mt-0.5 tabular-nums">
                    <strong>{r.count}</strong> {r.count === 1 ? "lead" : "leads"} · {fmtPercent(r.percent)} of {total}
                  </div>
                  <div className="mt-0.5 max-w-[220px] text-muted-foreground">{r.hint}</div>
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        </TooltipProvider>

        <p className="mt-2 text-xs text-muted-foreground">
          <span className="text-foreground">{progress.goal}</span> reached · {progress.ended} ended · {progress.inProgress} in progress
          {warm && (
            <TooltipProvider delayDuration={0} skipDelayDuration={0}>
              {" · "}
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="cursor-default font-medium text-amber-600 dark:text-amber-400" tabIndex={0}>
                    {warm.warm} warm
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-[240px] border border-border bg-popover text-popover-foreground shadow-md">
                  <div className="text-sm font-semibold">Warm leads</div>
                  <div className="mt-0.5 tabular-nums">
                    <strong>{warm.warm}</strong> accepted or replied in the last {warm.windowDays} days
                  </div>
                  <div className="mt-0.5 text-muted-foreground">
                    {warm.cooled} connected leads have been quiet for longer and cooled down. A new reply makes a lead warm again for {warm.windowDays} more days.
                  </div>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
        </p>
      </CardContent>
    </Card>
  );
}
