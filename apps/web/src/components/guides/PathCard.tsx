import { Link } from "react-router-dom";
import { AlertCircleIcon, ArrowRightIcon, CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import type { PathStepState, PathSummary } from "@/lib/guides/path";
import { cn } from "@/lib/utils";

const STATUS_WORD: Record<PathStepState["status"], string> = {
  done: "Done",
  next: "Next",
  todo: "Not yet",
  attention: "Needs you",
  none: "",
};

function Marker({ step }: { step: PathStepState }) {
  const base = "relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full border-2 bg-card text-xs font-semibold tabular-nums";
  if (step.status === "done") return <span className={cn(base, "border-success bg-success text-white")}><CheckIcon aria-hidden className="size-4" /></span>;
  if (step.status === "attention") return <span className={cn(base, "border-warning text-warning-fg")}><AlertCircleIcon aria-hidden className="size-4" /></span>;
  if (step.status === "next") return <span className={cn(base, "border-primary bg-primary text-primary-foreground")}>{step.index + 1}</span>;
  return <span className={cn(base, "border-border text-muted-foreground")}>{step.index + 1}</span>;
}

function StatusChip({ step }: { step: PathStepState }) {
  const word = STATUS_WORD[step.status];
  if (!word) return null;
  const tone =
    step.status === "done" ? "bg-success-bg text-success-fg"
    : step.status === "next" ? "bg-primary/10 text-primary"
    : step.status === "attention" ? "bg-warning-bg text-warning-fg"
    : "bg-muted text-muted-foreground";
  return <span className={cn("inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium", tone)}>{word}</span>;
}

const WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

/** "Six steps, plus one optional" in the same words as the "5 of 6 done" counter beside it (which leaves optional steps out). */
export function pathIntro(steps: Array<{ optional?: boolean }>): string {
  const optional = steps.filter((s) => s.optional).length;
  const required = steps.length - optional;
  const word = WORDS[required] ?? String(required);
  const head = `${word} ${required === 1 ? "step" : "steps"}`;
  return optional > 0 ? `${head}, plus ${optional === 1 ? "one optional step" : `${WORDS[optional]?.toLowerCase() ?? optional} optional steps`},` : head;
}

/**
 * The Getting started path: a vertical trail of steps (the count is read from the list). Each step's status is what the workspace really shows; a step the app cannot
 * judge has no status chip at all (never a guess), and the last one can be ticked by the person.
 */
export function PathCard({ steps, summary, loading, onMark }: { steps: PathStepState[]; summary: PathSummary; loading: boolean; onMark: (id: string, on: boolean) => void }) {
  return (
    <section aria-labelledby="path-title" className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 px-4 pb-1 pt-4 md:px-6 md:pt-5">
        <div>
          <h2 id="path-title" className="text-base font-semibold leading-6">Getting started</h2>
          <p className="text-sm text-muted-foreground">{pathIntro(steps)} from sign up to your first reply. Each one reads your real workspace.</p>
        </div>
        {!summary.unknown && !loading && (
          <p className="text-sm font-medium tabular-nums text-muted-foreground" aria-live="polite">{summary.done} of {summary.total} done</p>
        )}
      </div>
      {loading ? (
        <div className="space-y-4 p-4 md:p-6" aria-busy="true" aria-label="Checking your workspace">
          {[0, 1, 2, 3].map((i) => <div key={i} className="flex gap-3"><Skeleton className="size-8 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-2/3" /></div></div>)}
        </div>
      ) : (
        <ol className="p-4 md:p-6">
          {steps.map((s, i) => {
            const last = i === steps.length - 1;
            return (
              <li key={s.id} className="relative flex gap-3.5 pb-6 last:pb-0" aria-current={s.status === "next" ? "step" : undefined}>
                {!last && <span aria-hidden className={cn("absolute left-4 top-8 -ml-px h-[calc(100%-1.5rem)] w-0.5", s.status === "done" ? "bg-success/50" : "bg-border")} />}
                <Marker step={s} />
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h3 className={cn("text-sm font-semibold leading-6", s.status === "done" && "text-muted-foreground")}>{s.title}</h3>
                    {s.optional && <span className="inline-flex h-5 items-center rounded-full border px-2 text-[11px] font-medium text-muted-foreground">Optional</span>}
                    <StatusChip step={s} />
                  </div>
                  <p className="text-sm text-muted-foreground">{s.summary}</p>
                  {s.detail && <p className={cn("mt-0.5 text-xs", s.status === "attention" ? "text-warning-fg" : "text-muted-foreground")}>{s.detail}</p>}
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
                    {s.status !== "done" && (
                      <Button asChild size="sm" variant={s.status === "next" || s.status === "attention" ? "default" : "outline"} className="h-8">
                        <Link to={s.to}>{s.action} <ArrowRightIcon /></Link>
                      </Button>
                    )}
                    <Link to={`/guides/${s.guide}`} className="text-sm font-medium text-primary underline-offset-2 hover:underline">Read the guide</Link>
                    {s.manual && (
                      <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
                        <Checkbox checked={s.marked} onCheckedChange={(v) => onMark(s.id, v === true)} />
                        I have done this
                      </label>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
