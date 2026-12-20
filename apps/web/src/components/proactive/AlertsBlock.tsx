"use client";

/**
 * Alerts and opportunities in Pluto panel: a reply or acceptance rate that dropped, replies waiting too long, interested leads with no meeting, a clearly
 * better campaign, and so on. Rates come with the number of people behind them: under 5 there is no alert, under 20 it says "directional". An alert never acts:
 * it links to the screen that fixes it, or lets you ask Pluto to look into it (which only makes drafts and plans).
 */

import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRight, BellRing, Lightbulb, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CountChip, EmptyState, SectionCard, toneSurface, type Tone } from "@/components/ds";
import { useAlertsQuery } from "@/hooks/useProactive";
import { useCopilotOptional } from "@/components/copilot/CopilotProvider";
import { cn } from "@/lib/utils";

const TONE: Record<string, Tone> = { danger: "danger", warning: "warning", info: "info" };

export function AlertsBlock({ onNavigate }: { onNavigate?: () => void }) {
  const q = useAlertsQuery();
  const copilot = useCopilotOptional();
  const name = copilot?.name ?? "Pluto";
  const alerts = q.data?.alerts ?? [];
  return (
    <SectionCard
      title={<span className="inline-flex items-center gap-2">Alerts and opportunities{alerts.length > 0 && <CountChip>{alerts.length}</CountChip>}</span>}
      description="Fixed rules over your own numbers. They never act."
      footer={<span>Rates need at least 5 people in both periods. Under 20 an alert says directional. <Link to="/settings?tab=copilot" onClick={onNavigate} className="font-medium text-primary hover:underline">Alert settings</Link></span>}
    >
      {q.isPending ? (
        <ul aria-busy="true" aria-label="Alerts are loading" className="divide-y">{[0, 1].map((i) => <li key={i} className="flex items-center gap-3 py-3"><Skeleton className="size-8 rounded-md" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/2" /></div></li>)}</ul>
      ) : q.isError ? (
        <EmptyState variant="error" title="Could not load the alerts" description="This is not an empty list: the check itself failed." action={{ label: "Retry", onClick: () => q.refetch() }} className="border-0 p-4" />
      ) : alerts.length === 0 ? (
        <div className="flex items-start gap-3 py-1">
          <BellRing aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <p className="text-sm font-medium">No alerts right now</p>
            <p className="text-sm text-muted-foreground">{q.data && !q.data.heavy_ready ? "The funnel comparisons are checked every half hour and have not run yet." : "Nothing dropped, stalled or waited too long, and no campaign stands out yet."}</p>
          </div>
        </div>
      ) : (
        <ul className="divide-y" aria-label="Alerts">
          {alerts.map((a) => (
            <li key={a.fingerprint} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
              <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-md", toneSurface[TONE[a.severity] ?? "info"])}>
                {a.kind === "opportunity" ? <Lightbulb aria-hidden className="size-4" /> : <AlertTriangle aria-hidden className="size-4" />}
                <span className="sr-only">{a.kind === "opportunity" ? "Opportunity: " : "Alert: "}</span>
              </span>
              <div className="min-w-0 flex-[1_1_14rem]">
                <p className="text-sm font-medium">{a.title}</p>
                <p className="text-sm text-muted-foreground">{a.detail}</p>
                {a.sample && <p className="mt-1 text-xs text-muted-foreground">Based on {a.sample.den} people{a.sample.directional ? ", a small sample: directional only" : ""}.</p>}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button asChild size="sm" variant="outline"><Link to={a.href} onClick={onNavigate}>{a.action_label} <ArrowRight aria-hidden /></Link></Button>
                {a.copilot_prompt && copilot && !copilot.disabled && (
                  <Button size="sm" variant="ghost" onClick={() => { copilot.setTab("chat"); void copilot.chat.send(a.copilot_prompt!); }}><Sparkles /> Ask {name}</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
