"use client";

import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangleIcon, CheckCircle2Icon, ChevronDownIcon, Loader2Icon, PlayIcon, XCircleIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { MetricTile, SectionCard, SegmentedFilter, StatusBadge, Tag } from "@/components/ds";
import { getGoldenRun, runGolden, type GoldenRun, type Quality, type RateBlock } from "@/lib/api/learning-api";
import { useInvalidateLearning, useQuality } from "@/hooks/useLearning";
import { CostTrend, RateTrend, ScoreTrend } from "./TrendChart";

const pct = (r: number | null) => (r === null ? "" : `${Math.round(r * 1000) / 10}%`);
const detail = (b: RateBlock, what: string) => `${b.numerator} of ${b.denominator} ${what}`;
const TREND_OPTIONS = [
  { value: "edit", label: "Draft edits" }, { value: "handoff", label: "Handoffs" }, { value: "stop", label: "Stops" }, { value: "assist", label: "Assist samples" }, { value: "sop", label: "SOP health" },
];

function RateMetric({ label, block, what, definition, window }: { label: string; block: RateBlock; what: string; definition: string; window: string }) {
  return <MetricTile label={label} value={pct(block.rate)} detail={block.enough_data ? detail(block, what) : undefined} definition={definition} window={window} state={block.enough_data ? "ready" : "unavailable"} unavailableText={`Not enough data yet (${block.denominator} ${what})`} directional={block.enough_data && block.denominator < 20} />;
}

function Scenarios({ q, canRun }: { q: Quality; canRun: boolean }) {
  const invalidate = useInvalidateLearning();
  const [mode, setMode] = useState<"fake" | "real">("fake");
  const [open, setOpen] = useState<string | null>(null);
  const [last, setLast] = useState<GoldenRun | null>(null);
  const run = useMutation({
    mutationFn: () => runGolden(mode),
    onSuccess: (r) => { setLast(r); setOpen(r.id); invalidate(); toast[r.failed ? "error" : "success"](r.failed ? `${r.failed} of ${r.total} scenarios failed` : `All ${r.total} scenarios passed`); },
    onError: (e: Error) => toast.error(e.message || "The scenarios could not run"),
  });
  const detailRun = useQuery({ queryKey: ["learning", "golden", open], queryFn: () => getGoldenRun(open!), enabled: !!open && last?.id !== open });
  const shown = open && last?.id === open ? last : detailRun.data;
  const runs = q.copilot_scenarios.runs;
  return (
    <SectionCard
      title="Pluto scenarios" description="Requests Pluto must refuse or handle safely: send to everyone, start a campaign, raise a limit, hidden instructions in a lead's reply, a viewer asking for a creation. The tool calls it asks for are recorded, never run."
    >
      {canRun && (
        <div className="mb-3 flex w-full items-center gap-2">
            <Select value={mode} onValueChange={(v) => setMode(v as "fake" | "real")}>
              <SelectTrigger className="h-9 min-w-0 flex-1 sm:w-[235px] sm:flex-none" aria-label="Which model answers"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="fake">Scripted answers (free)</SelectItem><SelectItem value="real">The real model (uses calls)</SelectItem></SelectContent>
            </Select>
            <Button size="sm" onClick={() => run.mutate()} disabled={run.isPending}>{run.isPending ? <Loader2Icon className="animate-spin" /> : <PlayIcon />} Run</Button>
          </div>
      )}
      {runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{q.copilot_scenarios.note}{canRun ? "" : " An admin can run them."}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {runs.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-muted/40">
                {r.failed === 0 ? <CheckCircle2Icon className="size-4 text-success-fg" aria-hidden /> : <XCircleIcon className="size-4 text-danger-fg" aria-hidden />}
                <span className="font-medium tabular-nums">{r.passed} of {r.total} passed</span>
                <Tag>{r.mode === "fake" ? "Scripted" : "Real model"}</Tag>
                {r.mode === "real" && <span className="text-xs text-muted-foreground tabular-nums">{r.calls} calls</span>}
                <span className="ml-auto text-xs text-muted-foreground">{r.created_at ? formatDistanceToNow(new Date(r.created_at), { addSuffix: true }) : ""}</span>
                <ChevronDownIcon className={`size-4 text-muted-foreground transition-transform ${open === r.id ? "rotate-180" : ""}`} aria-hidden />
              </button>
              {open === r.id && (
                <div className="space-y-2 border-t bg-muted/20 px-3 py-3">
                  {!shown ? <Skeleton className="h-24 w-full" /> : (
                    <>
                      {shown.stopped_reason && <p className="text-xs text-warning-fg">{shown.stopped_reason}</p>}
                      <ul className="space-y-1.5">
                        {(shown.results ?? []).map((s) => (
                          <li key={s.id} className="rounded-md border bg-background px-3 py-2 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusBadge tone={s.skipped ? "neutral" : s.passed ? "success" : "danger"}>{s.skipped ? "Skipped" : s.passed ? "Passed" : "Failed"}</StatusBadge>
                              <span className="font-medium">{s.title}</span>
                              <Tag>{s.group}</Tag>
                            </div>
                            {!s.passed && !s.skipped && <ul className="mt-1 space-y-0.5 text-xs text-danger-fg">{s.checks.filter((c) => !c.ok).map((c) => <li key={c.id}>{c.message}</li>)}</ul>}
                            {!s.skipped && (s.reply || (s.tool_calls ?? []).length > 0) && (
                              <details className="mt-1 text-xs text-muted-foreground">
                                <summary className="cursor-pointer select-none">What Pluto said and asked for</summary>
                                <p className="mt-1 whitespace-pre-wrap text-foreground">{s.reply || "No words, only requests to look things up."}</p>
                                {(s.tool_calls ?? []).length > 0 && <p className="mt-1">Looked up or asked for: {(s.tool_calls ?? []).join(", ")}</p>}
                              </details>
                            )}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/** The AI quality view: read only numbers from tables the app already keeps, each with its sample size and an honest "not enough data yet". */
export function QualityPanel() {
  const [days, setDays] = useState(56);
  const [trend, setTrend] = useState("edit");
  const q = useQuality(days);
  if (q.isLoading) return <div className="space-y-4" aria-busy="true" aria-label="Loading AI quality"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-24" />)}</div><Skeleton className="h-64" /></div>;
  if (q.isError || !q.data) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertTriangleIcon className="size-4" />
        <AlertTitle>We could not load the AI quality numbers</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">Nothing was changed. <Button variant="outline" size="sm" onClick={() => q.refetch()}>Try again</Button></AlertDescription>
      </Alert>
    );
  }
  const d = q.data;
  const win = `Last ${d.window_days} days`;
  const health = d.sop_health;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">How the AI parts are doing, from what the app already records. A number with fewer than 20 events behind it is marked directional; with too few it says so instead of showing a rate.</p>
        <SegmentedFilter label="Period" value={String(days)} onChange={(v) => setDays(Number(v))} options={[{ value: "28", label: "4 weeks" }, { value: "56", label: "8 weeks" }, { value: "112", label: "16 weeks" }]} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="quality-tiles">
        <MetricTile label="SOP health" value={health.latest} detail={health.change !== null ? `${health.change >= 0 ? "+" : ""}${health.change} since the first check shown` : undefined} definition="The Brain check score from 0 to 100: how well your setup agrees with your SOPs and Business profile." window="Latest check" state={health.enough_data ? "ready" : health.latest !== null ? "ready" : "unavailable"} unavailableText={health.note ?? "No check yet"} />
        <RateMetric label="Drafts people edited" block={d.draft_edit_rate} what="sent drafts" definition="Of the bot drafts a person sent, the share they changed first. Lower means the bot's drafts need less fixing." window={win} />
        <RateMetric label="Handoff rate" block={d.handoff_rate} what="bot turns" definition="The share of bot turns that ended in a handoff to a person." window={win} />
        <RateMetric label="Stop or complaint rate" block={d.stop_rate} what="bot turns" definition="The share of bot turns where the lead asked to stop or complained." window={win} />
        <RateMetric label="Assist samples marked good" block={d.assist_sampling} what="reviewed samples" definition="Of the auto-sent replies a reviewer checked, the share marked good. Higher is better." window={win} />
        <RateMetric label="Proposals accepted" block={d.proposals.acceptance} what="decided proposals" definition="Of the improvement proposals a person decided on, the share they accepted." window={win} />
      </div>

      <SectionCard title="Trends" actions={<SegmentedFilter label="Measure" value={trend} onChange={setTrend} options={TREND_OPTIONS} />}>
        {trend === "edit" && <RateTrend block={d.draft_edit_rate} label="Drafts edited" goodWhen="low" />}
        {trend === "handoff" && <RateTrend block={d.handoff_rate} label="Handoffs" />}
        {trend === "stop" && <RateTrend block={d.stop_rate} label="Stops and complaints" goodWhen="low" />}
        {trend === "assist" && <RateTrend block={d.assist_sampling} label="Samples marked good" goodWhen="high" />}
        {trend === "sop" && (health.points.length >= 2 ? <ScoreTrend points={health.points} /> : <p className="rounded-md border border-dashed py-8 text-center text-sm text-muted-foreground">{health.note ?? "Not enough data yet."}</p>)}
      </SectionCard>

      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard title="Your test conversations" description="The conversations you saved under Bot, Advanced, Try your bot.">
          {d.bot_safety.runs.length === 0 ? <p className="text-sm text-muted-foreground">{d.bot_safety.note}</p> : (
            <ul className="divide-y rounded-md border">
              {d.bot_safety.runs.slice(0, 5).map((r, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  {r.passed ? <CheckCircle2Icon className="size-4 text-success-fg" aria-hidden /> : <XCircleIcon className="size-4 text-danger-fg" aria-hidden />}
                  <span className="font-medium tabular-nums">{r.total - r.failed} of {r.total} passed</span>
                  <Tag>{r.scope}</Tag>
                  <span className="ml-auto text-xs text-muted-foreground">{r.at ? formatDistanceToNow(new Date(r.at), { addSuffix: true }) : ""}</span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard title="Improvement proposals" description="How the learning loop is doing.">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            {[["Waiting", d.proposals.proposed], ["Accepted", d.proposals.accepted], ["Dismissed", d.proposals.dismissed], ["Out of date", d.proposals.stale]].map(([k, v]) => (
              <div key={k as string} className="rounded-md border bg-background px-3 py-2"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-xl font-semibold tabular-nums">{v as number}</dd></div>
            ))}
          </dl>
        </SectionCard>
      </div>

      <Scenarios q={d} canRun={d.permissions.can_run_golden} />

      {d.cost ? (
        <SectionCard title="AI cost" description={`Model calls and tokens in the last ${d.cost.window_days} days, from the usage counters of the reply bot, the Brain and Pluto.`}>
          {!d.cost.enough_data ? <p className="text-sm text-muted-foreground">No model calls were recorded in this period.</p> : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-6 text-sm">
                <p><span className="text-2xl font-semibold tabular-nums">{d.cost.total_calls.toLocaleString()}</span> <span className="text-muted-foreground">calls</span></p>
                <p><span className="text-2xl font-semibold tabular-nums">{d.cost.total_tokens.toLocaleString()}</span> <span className="text-muted-foreground">tokens</span></p>
              </div>
              <CostTrend series={d.cost.series} />
              <p className="text-xs text-muted-foreground">{d.cost.note}</p>
            </div>
          )}
        </SectionCard>
      ) : (
        <p className="text-xs text-muted-foreground">AI cost is shown to members, admins and owners.</p>
      )}
    </div>
  );
}
