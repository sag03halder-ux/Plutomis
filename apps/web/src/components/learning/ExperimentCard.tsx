"use client";

import { formatDistanceToNow } from "date-fns";
import { FlaskConicalIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge, Tag, toneBorder, type Tone } from "@/components/ds";
import type { Arm, Comparison, Experiment, ExperimentStatus } from "@/lib/api/learning-api";
import { cn } from "@/lib/utils";

const STATUS: Record<ExperimentStatus, { tone: Tone; label: string }> = {
  proposed: { tone: "neutral", label: "Proposed" }, ready: { tone: "info", label: "Ready to assign" }, running: { tone: "info", label: "Counting" },
  concluded: { tone: "success", label: "Concluded" }, stopped: { tone: "neutral", label: "Stopped" }, dismissed: { tone: "neutral", label: "Dismissed" },
};
export const pct = (r: number | null, d = 1) => (r === null ? "no data" : `${(r * 100).toFixed(d)}%`);
const points = (r: number | null) => (r === null ? "" : `${r >= 0 ? "+" : ""}${(r * 100).toFixed(1)} points`);

/** The honest sentence for a comparison: what the numbers allow us to say, and nothing more. */
export function verdict(c: Comparison | null, metric: string): { tone: Tone; title: string; detail: string } {
  if (!c) return { tone: "neutral", title: "Nothing to compare yet", detail: "Both texts need a campaign before anything can be counted." };
  const gap = `${metric.charAt(0).toUpperCase()}${metric.slice(1)}: B ${pct(c.b.rate)} against A ${pct(c.a.rate)}${c.diff !== null ? ` (${points(c.diff)}${c.diff_ci ? `, 95% range ${points(c.diff_ci[0])} to ${points(c.diff_ci[1])}` : ""})` : ""}.`;
  switch (c.state) {
    case "not_enough_data": return { tone: "neutral", title: "Not enough data yet", detail: c.missing_trials > 0 ? `Each text needs ${c.min_sample} attempts before a result is named. The smaller one needs ${c.missing_trials} more. ${c.a.trials > 0 && c.b.trials > 0 ? gap : ""}` : "Both texts need activity before there is anything to compare." };
    case "directional": return { tone: "warning", title: "Directional only", detail: `${c.leader ? `${c.leader} is ahead so far, but ` : ""}an arm has fewer than 20 successes or failures, so this could be chance. ${gap}` };
    case "no_clear_difference": return { tone: "neutral", title: "No clear difference", detail: `The data cannot tell the two texts apart. ${gap}` };
    case "winner": return { tone: "success", title: `${c.winner} did better`, detail: gap };
  }
}

function ArmBox({ arm, exp, canAssign, onAssign, busy }: { arm: Arm; exp: Experiment; canAssign: boolean; onAssign: (a: Arm) => void; busy: boolean }) {
  const target = exp.min_sample;
  const pctDone = Math.min(100, Math.round((arm.trials / target) * 100));
  return (
    <div className="min-w-0 space-y-2 rounded-md border bg-background p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">Text {arm.label}{arm.label === "A" ? " (current)" : " (variant)"}</p>
        {arm.template_name && <Tag className="min-w-0 max-w-[11rem]"><span className="truncate">{arm.template_name}</span></Tag>}
      </div>
      <p className="line-clamp-3 break-words text-sm text-muted-foreground">{arm.text ?? "Not created yet"}</p>
      {arm.campaign_id ? (
        <div className="space-y-1.5 text-sm">
          <p className="truncate">Campaign: <span className="font-medium">{arm.campaign_name ?? "Unavailable"}</span></p>
          {arm.uses_text === false && <p className="text-xs text-warning-fg">This campaign's saved text does not match this text. Edit the campaign so it uses it, or the numbers do not belong to this text.</p>}
          <p className="tabular-nums"><span className="font-semibold">{arm.successes}</span> {exp.successes_label} of <span className="font-semibold">{arm.trials}</span> {exp.trials_label}: <span className="font-semibold">{pct(arm.rate)}</span></p>
          {arm.ci && arm.trials > 0 && <p className="text-xs tabular-nums text-muted-foreground">95% range {pct(arm.ci[0])} to {pct(arm.ci[1])}</p>}
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${Math.min(arm.trials, target)} of ${target} attempts`}><div className="h-full rounded-full bg-primary" style={{ width: `${pctDone}%` }} /></div>
          <p className="text-xs text-muted-foreground tabular-nums">{arm.trials >= target ? `Minimum reached: ${arm.trials} attempts` : `${arm.trials} of ${target} attempts needed`}</p>
        </div>
      ) : canAssign ? (
        <Button size="sm" variant="outline" onClick={() => onAssign(arm)} disabled={busy}>Choose the campaign for text {arm.label}</Button>
      ) : (
        <p className="text-xs text-muted-foreground">{exp.status === "proposed" ? "Waiting for an admin to set up the variants." : "An admin chooses the campaign."}</p>
      )}
    </div>
  );
}

export function ExperimentCard({ exp, canAdmin, canPropose, busy, onSetup, onAssign, onStop, onDismiss, onAdopt }: {
  exp: Experiment;
  canAdmin: boolean;
  canPropose: boolean;
  busy: boolean;
  onSetup: (e: Experiment) => void;
  onAssign: (e: Experiment, a: Arm) => void;
  onStop: (e: Experiment) => void;
  onDismiss: (e: Experiment) => void;
  onAdopt: (e: Experiment) => void;
}) {
  const s = STATUS[exp.status];
  const v = verdict(exp.comparison, exp.metric_label.toLowerCase());
  const showVerdict = exp.status === "running" || exp.status === "concluded" || exp.status === "stopped";
  const done = exp.status === "concluded" || exp.status === "stopped" || exp.status === "dismissed";
  return (
    <article className={cn("space-y-3 rounded-lg border bg-card p-4", exp.status === "concluded" && exp.comparison?.state === "winner" && toneBorder.success, done && "bg-muted/20")} aria-label={exp.name}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Tag><FlaskConicalIcon className="size-3" aria-hidden /> {exp.metric_label}</Tag>
            <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
            {exp.ai_created && <Tag>Suggested by Pluto</Tag>}
          </div>
          <h4 className="text-sm font-semibold leading-snug">{exp.name}</h4>
          {exp.hypothesis && <p className="text-sm text-muted-foreground">{exp.hypothesis}</p>}
        </div>
        <p className="text-xs text-muted-foreground">{exp.created_at ? formatDistanceToNow(new Date(exp.created_at), { addSuffix: true }) : ""}</p>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {exp.arms.map((a) => <ArmBox key={a.label} arm={a} exp={exp} canAssign={canAdmin && (exp.status === "ready" || (exp.status === "running" && !a.campaign_id))} onAssign={(x) => onAssign(exp, x)} busy={busy} />)}
      </div>

      {showVerdict && (
        <div className={cn("rounded-md border px-3 py-2.5", toneBorder[v.tone])} aria-live="polite">
          <p className="text-sm font-semibold">{v.title}</p>
          <p className="text-sm text-muted-foreground">{v.detail}</p>
          {exp.comparison?.notes.filter((n) => !/^(Not enough|Directional|The data cannot)/.test(n)).map((n) => <p key={n} className="mt-1 text-xs text-muted-foreground">{n}</p>)}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{exp.next_step} {exp.status !== "proposed" && exp.status !== "dismissed" ? exp.note : ""}</p>

      <div className="flex flex-wrap items-center gap-2">
        {exp.status === "proposed" && canAdmin && <Button size="sm" onClick={() => onSetup(exp)} disabled={busy}>{busy && <Loader2Icon className="animate-spin" />} Set up the variants</Button>}
        {exp.status === "proposed" && !canAdmin && <span className="text-xs text-muted-foreground">An admin or owner sets up the variants.</span>}
        {exp.status === "proposed" && canPropose && <Button size="sm" variant="outline" onClick={() => onDismiss(exp)} disabled={busy}>Dismiss</Button>}
        {(exp.status === "running" || exp.status === "ready") && canAdmin && <Button size="sm" variant="outline" onClick={() => onStop(exp)} disabled={busy}>Stop without a result</Button>}
        {exp.status === "concluded" && canPropose && (exp.adoption_proposal_id ? <span className="text-xs text-muted-foreground">A change was proposed. Review it under Proposals.</span> : <Button size="sm" onClick={() => onAdopt(exp)} disabled={busy}>Propose adopting the result</Button>)}
      </div>
    </article>
  );
}
