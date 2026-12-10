"use client";

/**
 * The stage rows of the funnel: label, how many reached the stage, step and overall conversion (always the counts first,
 * a percentage only when the sample allows it), the median time from the stage it is measured against, the "where they are"
 * bar (moved on, still waiting, ended) and, for stages with no source yet, an honest "Not tracked yet" row. With a comparison
 * on, each step shows the change against the previous period. Every number links to the Outreach list of exactly those leads.
 */
import { Link } from "react-router-dom";
import { Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { FunnelResult, FunnelStage, FunnelState, UntrackedStage } from "@/lib/api/funnel-api";
import { describeRate, describeTime, drillUrl, EVENT_STAGE_KEYS, formatDuration, STAGE_LABELS, type FunnelDrill } from "@/lib/funnel";
import { cn } from "@/lib/utils";

type Ctx = Omit<FunnelDrill, "stage" | "state">;
/** Where a click on a number or a bar goes (a stage key and a state). Saved funnels pass their own; the built-in funnel uses its Outreach link. */
export type DrillFn = (stageKey: string, state: FunnelState) => string;
/** The label of a stage key within one result (saved funnel steps are named by the person who built them). */
type LabelOf = (key: string) => string;

const n = (v: number) => v.toLocaleString();
const PARENT_NOUN: Record<string, string> = { replied: "reply", meeting_booked: "booked meeting" };
const GRID = "xl:grid-cols-[minmax(12rem,1.7fr)_5.5rem_8.5rem_6.5rem_8.5rem_minmax(0,1.5fr)]";

function Delta({ s }: { s: FunnelStage }) {
  const p = s.previous;
  if (!p || !s.step) return null;
  if (!p.comparable || p.delta_points === null) {
    return <p className="mt-0.5 text-xs text-muted-foreground">Not enough data to compare</p>;
  }
  const up = p.delta_points > 0;
  const flat = p.delta_points === 0;
  const prev = describeRate(p.step);
  return (
    <p className="mt-0.5 text-xs tabular-nums" title={`Previous period: ${prev.counts}${prev.percent ? `, ${prev.percent}` : ""}`}>
      <span className={cn("font-medium", flat ? "text-muted-foreground" : up ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")}>
        {flat ? "No change" : `${up ? "Up" : "Down"} ${Math.abs(p.delta_points)} points`}
      </span>
      <span className="text-muted-foreground"> from {prev.percent ?? prev.counts}</span>
    </p>
  );
}

function RateText({ rate, label, suffix }: { rate: FunnelStage["step"]; label: string; suffix?: string }) {
  const r = describeRate(rate);
  if (!rate) return <span className="text-muted-foreground">-</span>;
  return (
    <div className="min-w-0" aria-label={label}>
      <div className="text-sm tabular-nums">
        {r.percent ? <span className={cn("font-medium", r.directional && "text-muted-foreground")}>{r.percent}</span> : <span className="text-muted-foreground">-</span>}
        {r.directional && r.percent && <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">directional</span>}
      </div>
      <div className="text-xs text-muted-foreground tabular-nums">{r.counts}{suffix ? ` ${suffix}` : ""}</div>
    </div>
  );
}

function TimeCell({ s, labelOf }: { s: FunnelStage; labelOf: LabelOf }) {
  const t = describeTime(s.time_from_parent, s.reached);
  const since = s.time_from_parent && s.time_from_parent.coverage.n > 0 ? s.time_from_parent : null;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="min-w-0 cursor-default rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0} data-testid={`funnel-time-${s.key}`}>
            <div className={cn("text-sm tabular-nums", t.muted ? "text-muted-foreground" : "font-medium")}>
              {t.main}
              {t.directional && <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">directional</span>}
            </div>
            {t.sub && <div className="text-xs text-muted-foreground tabular-nums">{t.sub}</div>}
          </div>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs text-xs">
          {since && s.time_from_parent?.p75_seconds != null
            ? <>Median time from {labelOf(s.time_from_parent.from).toLowerCase()} to {s.label.toLowerCase()}; three quarters of leads took {formatDuration(s.time_from_parent.p75_seconds)} or less. </>
            : <>Time from {s.parent ? labelOf(s.parent).toLowerCase() : "the step before"} to {s.label.toLowerCase()}. </>}
          It only uses leads whose two times were recorded exactly, and only leads that did get here. Elapsed time, not working hours.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Meeting sources, no-shows, cancellations and won value: the extra facts of the booking and deal stages. */
function DetailLine({ s }: { s: FunnelStage }) {
  const d = s.detail as any;
  if (!d) return null;
  const SOURCE: Record<string, string> = { bot: "bot", booking_page: "booking page", manual: "by hand", link_only: "booking link", unknown: "other" };
  const parts: string[] = [];
  if (s.key === "meeting_booked") {
    const sources = Object.entries((d.sources ?? {}) as Record<string, number>).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
    if (sources.length) parts.push(`Booked: ${sources.map(([k, c]) => `${SOURCE[k] ?? k} ${n(c)}`).join(", ")}`);
    if (d.canceled > 0) parts.push(`${n(d.canceled)} canceled`);
  }
  if (s.key === "meeting_held" && d.no_show > 0) parts.push(`${n(d.no_show)} no-show${d.no_show === 1 ? "" : "s"}`);
  if (s.key === "deal_won" && Array.isArray(d.value) && d.value.length) {
    parts.push(d.value.map((v: any) => `${Number(v.total).toLocaleString(undefined, { maximumFractionDigits: 0 })} ${v.currency}`).join(" and ") + ` from ${n(d.value.reduce((a: number, v: any) => a + v.deals, 0))} deal${d.value.reduce((a: number, v: any) => a + v.deals, 0) === 1 ? "" : "s"}`);
  }
  if (!parts.length) return null;
  return <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{parts.join(". ")}</p>;
}

function QualityNote({ s }: { s: FunnelStage }) {
  if (s.quality === "exact" || s.reached === 0) return null;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Info className="size-3" aria-hidden />
            {n(s.inferred)} inferred
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs text-xs">
          {n(s.inferred)} of {n(s.reached)} leads are counted without this stage's own exact date: through their status, through a later step
          {s.implied > 0 ? ` (${n(s.implied)} have no record of this step at all)` : ""}, or from an older reply date. The count is right, the time is not exact.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Moved on (solid), waiting (light), ended (outlined). Each segment is a link to those leads and the legend is text. */
function SplitBar({ s, total, drill }: { s: FunnelStage; total: number; drill: DrillFn }) {
  const width = total > 0 ? Math.max((s.reached / total) * 100, s.reached > 0 ? 1.5 : 0) : 0;
  const parts: Array<{ state: "moved_on" | "waiting" | "ended"; count: number; cls: string; label: string }> = [
    { state: "moved_on", count: s.moved_on ?? 0, cls: "bg-primary", label: "moved on" },
    { state: "waiting", count: s.waiting, cls: "bg-primary/25", label: "still waiting" },
    { state: "ended", count: s.ended, cls: "border border-dashed border-primary/60 bg-transparent", label: "ended" },
  ];
  return (
    <div className="space-y-1.5">
      <div className="h-6 w-full rounded-md bg-muted/50" role="group" aria-label={`${s.label}: where the ${n(s.reached)} leads are`}>
        <div className="flex h-full overflow-hidden rounded-md" style={{ width: `${width}%` }}>
          {s.reached > 0 &&
            parts
              .filter((p) => p.count > 0)
              .map((p) => (
                <Link
                  key={p.state}
                  to={drill(s.key, p.state)}
                  style={{ width: `${(p.count / s.reached) * 100}%` }}
                  className={cn("block h-full min-w-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1", p.cls)}
                  title={`${n(p.count)} ${p.label}. Open these leads`}
                  aria-label={`${s.label}: ${n(p.count)} ${p.label}. Open these leads`}
                />
              ))}
        </div>
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">
        {s.moved_on === null ? (
          <>{s.key === "deal_won" ? "Last step. " : "Later steps are not tracked yet. "}</>
        ) : (
          <>
            <span className="font-medium text-foreground">{n(s.moved_on)}</span> moved on,{" "}
          </>
        )}
        <span className="font-medium text-foreground">{n(s.waiting)}</span> waiting, <span className="font-medium text-foreground">{n(s.ended)}</span> ended
      </p>
    </div>
  );
}

export function FunnelStages({ result, ctx, drill }: { result: Pick<FunnelResult, "stages">; ctx?: Ctx; drill?: DrillFn }) {
  const go: DrillFn = drill ?? ((key, state) => drillUrl({ ...(ctx ?? {}), stage: key, state }));
  const labels = new Map(result.stages.map((s) => [s.key, s.label]));
  const labelOf: LabelOf = (key) => labels.get(key) ?? STAGE_LABELS[key] ?? key;
  const tracked = result.stages.filter((s): s is FunnelStage => s.tracked);
  const untracked = result.stages.filter((s): s is UntrackedStage => !s.tracked);
  const total = tracked[0]?.reached ?? 0;
  return (
    <div className="rounded-xl border bg-card">
      <div className={cn("hidden gap-4 border-b px-4 py-2.5 text-xs font-medium text-muted-foreground xl:grid", GRID)}>
        <span>Stage</span>
        <span className="text-right">Reached</span>
        <span>Step conversion</span>
        <span>Of all leads</span>
        <span>Median time</span>
        <span>Where they are now</span>
      </div>
      <ol className="divide-y">
        {tracked.map((s) => {
          const parentLabel = s.parent ? labelOf(s.parent) : null;
          const isEvent = EVENT_STAGE_KEYS.includes(s.key);
          const lost = s.moved_on === null ? null : s.waiting + s.ended;
          return (
            <li key={s.key} className={cn("grid gap-x-4 gap-y-2 px-4 py-3 xl:items-center", GRID)} data-testid={`funnel-stage-${s.key}`}>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-sm font-medium">{s.label}</h3>
                </div>
                <p className="text-xs text-muted-foreground">{s.hint}</p>
                <DetailLine s={s} />
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2">
                  <QualityNote s={s} />
                  {s.implied > 0 && s.key !== "added" && (
                    <span className="text-xs text-muted-foreground tabular-nums">{n(s.implied)} implied by a later step</span>
                  )}
                  {(s.outside_parent ?? 0) > 0 && (
                    <span className="text-xs text-muted-foreground tabular-nums">{n(s.outside_parent!)} without a {PARENT_NOUN[s.parent ?? ""] ?? parentLabel?.toLowerCase()}</span>
                  )}
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-2 xl:block xl:text-right">
                <span className="text-xs text-muted-foreground xl:hidden">Reached</span>
                <Link
                  to={go(s.key, "reached")}
                  className="rounded text-xl font-semibold tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={`${n(s.reached)} leads, ${n(s.people)} ${s.people === 1 ? "person" : "people"}. Open these leads`}
                >
                  {n(s.reached)}
                </Link>
                {s.people !== s.reached && <div className="hidden text-xs text-muted-foreground tabular-nums xl:block">{n(s.people)} people</div>}
              </div>
              <div className="flex items-baseline justify-between gap-2 xl:block">
                <span className="text-xs text-muted-foreground xl:hidden">Step conversion</span>
                <div className="text-right xl:text-left">
                  <RateText rate={s.step} label={`${s.label}: conversion from ${parentLabel ?? "the step before"}`} suffix={isEvent ? parentLabel?.toLowerCase() : undefined} />
                  <Delta s={s} />
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-2 xl:block">
                <span className="text-xs text-muted-foreground xl:hidden">Of all leads</span>
                <div className="text-right xl:text-left"><RateText rate={s.overall} label={`${s.label}: conversion from all leads`} /></div>
              </div>
              <div className="flex items-baseline justify-between gap-2 xl:block">
                <span className="text-xs text-muted-foreground xl:hidden">Median time</span>
                {s.parent && !("kind" in s && !s.time_from_parent)
                  ? <div className="text-right xl:text-left"><TimeCell s={s} labelOf={labelOf} /></div>
                  : <span className="text-muted-foreground" title={s.parent ? "A time is shown between two built-in stages only" : undefined}>-</span>}
              </div>
              <div className="min-w-0">
                <SplitBar s={s} total={total} drill={go} />
                {lost !== null && lost > 0 && s.key !== "added" && (
                  <p className="mt-1 text-xs text-muted-foreground tabular-nums">Drop-off to the next step: {n(lost)}</p>
                )}
              </div>
            </li>
          );
        })}
        {untracked.map((s) => (
          <li key={s.key} className="grid gap-1 px-4 py-3 xl:grid-cols-[minmax(9rem,1.15fr)_minmax(0,6fr)] xl:items-center xl:gap-4" data-testid={`funnel-stage-${s.key}`}>
            <h3 className="text-sm font-medium text-muted-foreground">{s.label}</h3>
            <p className="text-sm text-muted-foreground">
              <Badge variant="outline" className="mr-2 font-normal">Not tracked yet</Badge>
              {s.reason}
            </p>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-4 rounded-sm bg-primary" aria-hidden /> Moved on to the next step</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-4 rounded-sm bg-primary/25" aria-hidden /> Still waiting</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-4 rounded-sm border border-dashed border-primary/60" aria-hidden /> Ended (failed, declined, withdrawn, finished or ignored)</span>
      </div>
    </div>
  );
}
