"use client";

/**
 * What the funnel says in plain words: the biggest leak, the slowest step and the best campaign or lead sheet. Each one carries its
 * sample size, small samples are marked directional, and the leak links to the leads behind it.
 */
import { Link } from "react-router-dom";
import { ArrowRight, Clock, Trophy, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BestGroup, BiggestLeak, FunnelInsight, FunnelState, SlowestStep } from "@/lib/api/funnel-api";
import { drillUrl, formatDuration, type FunnelDrill } from "@/lib/funnel";

type Ctx = Omit<FunnelDrill, "stage" | "state">;
type DrillFn = (stageKey: string, state: FunnelState) => string;
const n = (v: number) => v.toLocaleString();
const Directional = () => <span className="ml-1.5 rounded bg-background/70 px-1.5 py-0.5 text-xs text-muted-foreground">directional, small sample</span>;

function Leak({ leak, drill }: { leak: BiggestLeak; drill: DrillFn }) {
  return (
    <div className="rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/30 dark:bg-amber-500/10" data-testid="biggest-leak">
      <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-amber-800 dark:text-amber-300"><TriangleAlert className="size-3.5" aria-hidden /> Biggest leak</p>
      <p className="mt-0.5">
        <span className="font-medium">{leak.from_label} to {leak.to_label.toLowerCase()}.</span>{" "}
        {n(leak.lost)} of {n(leak.sample)} leads that reached {leak.from_label.toLowerCase()} did not get further
        ({n(leak.waiting)} still waiting, {n(leak.ended)} ended).
        {leak.directional && <Directional />}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {leak.waiting > 0 && (
          <Button variant="outline" size="sm" asChild className="bg-background/70">
            <Link to={drill(leak.from_stage, "waiting")}>Review {n(leak.waiting)} waiting <ArrowRight /></Link>
          </Button>
        )}
        {leak.ended > 0 && (
          <Button variant="outline" size="sm" asChild className="bg-background/70">
            <Link to={drill(leak.from_stage, "ended")}>Review {n(leak.ended)} ended <ArrowRight /></Link>
          </Button>
        )}
      </div>
    </div>
  );
}

const WAITS: Record<SlowestStep["waits_on"], string> = {
  lead: "This time is spent waiting for the lead.",
  us: "This time is on our side, so it is the one you can shorten.",
  schedule: "This is the wait for the meeting date.",
};

function Slowest({ s }: { s: SlowestStep }) {
  return (
    <div className="rounded-xl border bg-card px-4 py-3 text-sm" data-testid="slowest-step">
      <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground"><Clock className="size-3.5" aria-hidden /> Slowest step</p>
      <p className="mt-0.5">
        <span className="font-medium">{s.from_label} to {s.to_label.toLowerCase()}</span> takes a median of <span className="font-medium tabular-nums">{formatDuration(s.median_seconds)}</span>
        {s.p75_seconds !== null && <> (three quarters take {formatDuration(s.p75_seconds)} or less)</>}, from {n(s.n)} leads with exact times.
        {s.directional && <Directional />}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{WAITS[s.waits_on]}</p>
    </div>
  );
}

function Best({ b }: { b: BestGroup }) {
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const noun = b.dimension === "lead_sheet" ? "lead sheet" : "campaign";
  return (
    <div className="rounded-xl border bg-card px-4 py-3 text-sm" data-testid="best-group">
      <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground"><Trophy className="size-3.5" aria-hidden /> Best {noun} for replies</p>
      <p className="mt-0.5">
        <span className="font-medium">{b.label}</span>: {pct(b.rate)} replied ({n(b.numerator)} of {n(b.denominator)} messaged leads)
        {b.runner_up && <>, next is {b.runner_up.label} at {pct(b.runner_up.rate)} ({n(b.runner_up.numerator)} of {n(b.runner_up.denominator)})</>}.
        {b.directional && <Directional />}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {b.clear ? "The gap is larger than the sampling noise, so it is a real difference." : "Ahead, but the samples are too close to say it is a real difference."}
      </p>
    </div>
  );
}

export function FunnelInsights({ insights, ctx, drill }: { insights: FunnelInsight[]; ctx?: Ctx; drill?: DrillFn }) {
  if (insights.length === 0) return null;
  const go: DrillFn = drill ?? ((key, state) => drillUrl({ ...(ctx ?? {}), stage: key, state }));
  const leak = insights.find((i): i is BiggestLeak => i.kind === "biggest_leak");
  const others = insights.filter((i) => i.kind !== "biggest_leak");
  return (
    <div className="space-y-3" aria-label="Insights">
      {leak && <Leak leak={leak} drill={go} />}
      {others.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {others.map((i) => (i.kind === "slowest_step" ? <Slowest key={i.kind} s={i} /> : i.kind === "best_group" ? <Best key={i.kind} b={i} /> : null))}
        </div>
      )}
    </div>
  );
}
