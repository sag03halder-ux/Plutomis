import { useEffect, useState, type ReactNode } from "react";
import { AlertCircleIcon, Loader2Icon, RotateCcwIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { StatusBadge, Stepper, type Step } from "@/components/ds";
import type { AiTask } from "@/lib/api/ai-tasks-api";

/** "0:42", "3:07", "1:02:11": how long a task has run or took. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

/** Counts up while the task runs; stops at the finish time once it has ended. */
function useElapsed(task: AiTask): number {
  const start = new Date(task.created_at).getTime();
  const end = task.finished_at ? new Date(task.finished_at).getTime() : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (end !== null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [end]);
  return (end ?? now) - start;
}

/** The step the task is on, as an index into `steps` (the step keys are the stage names the server reports). */
export function currentStep(task: AiTask, steps: (Step & { stage: string })[]): number {
  if (task.status === "done") return steps.length;
  const i = steps.findIndex((s) => s.stage === task.stage);
  return i < 0 ? 0 : i;
}

export type TaskStep = Step & { stage: string };

/**
 * What a background AI task looks like on the page, built from the task record itself: while it runs, a live step trail and a timer; when it is done,
 * what it found (`renderResult`); when it failed, why and a way to run it again. It is the same record after a refresh, so it looks the same.
 */
export function TaskPanel<R>({ task, steps, runningTitle, renderResult, onRetry, onDismiss, canRetry = true, failedExtra }: {
  task: AiTask<R>;
  steps: TaskStep[];
  runningTitle: string;
  renderResult: (result: R, task: AiTask<R>) => ReactNode;
  onRetry: () => void;
  onDismiss: () => void;
  canRetry?: boolean;
  /** Extra help under a failure (for example a link to the page that fixes it). */
  failedExtra?: (task: AiTask<R>) => ReactNode;
}) {
  const elapsed = useElapsed(task);
  const detail = task.stages.length > 0 ? task.stages[task.stages.length - 1]?.detail : undefined;

  if (task.status === "failed") {
    return (
      <Alert variant="destructive" role="alert" data-testid="task-failed">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>Nothing was changed</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>{task.error?.message ?? "This did not finish."}</p>
          <div className="flex flex-wrap gap-2">
            {failedExtra?.(task)}
            {canRetry && <Button size="sm" variant="outline" onClick={onRetry}><RotateCcwIcon /> Run again</Button>}
            <Button size="sm" variant="ghost" onClick={onDismiss}>Hide</Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (task.status === "done") {
    return (
      <section className="space-y-3 rounded-lg border bg-card p-4" data-testid="task-done" aria-label="Result">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusBadge tone="success">Finished</StatusBadge>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>Took {formatElapsed(elapsed)}</span>
            <Button size="icon" variant="ghost" className="size-7" onClick={onDismiss} aria-label="Hide this result"><XIcon /></Button>
          </div>
        </div>
        {task.result !== null && renderResult(task.result, task)}
      </section>
    );
  }

  return (
    <section className="space-y-4 rounded-lg border bg-card p-4" data-testid="task-running" aria-live="polite" aria-label={runningTitle}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Loader2Icon className="size-4 animate-spin text-primary" aria-hidden />
          <h3 className="text-sm font-semibold">{runningTitle}</h3>
          <StatusBadge tone="info" pulse>Running</StatusBadge>
        </div>
        <span className="text-xs tabular-nums text-muted-foreground" data-testid="task-elapsed">{formatElapsed(elapsed)}</span>
      </div>
      <Stepper steps={steps.map((s) => ({ id: s.id, label: s.label, description: s.stage === task.stage && detail ? detail : s.description }))} current={currentStep(task, steps)} />
      <p className="text-xs text-muted-foreground">You can refresh or leave this page. It keeps running here, and the result will be waiting when you come back.</p>
    </section>
  );
}
