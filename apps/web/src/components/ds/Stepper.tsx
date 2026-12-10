import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface Step {
  id: string;
  label: string;
  description?: string;
}

/**
 * A progress trail for wizards and setup checklists (import wizard, "connect LinkedIn, create a list, create a campaign").
 * Steps before `current` are done, `current` is highlighted, the rest are upcoming. Every state has a word or an icon.
 */
export function Stepper({ steps, current, className }: { steps: Step[]; current: number; className?: string }) {
  return (
    <ol className={cn("flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-2", className)} aria-label="Progress">
      {steps.map((s, i) => {
        const state = i < current ? "done" : i === current ? "current" : "upcoming";
        return (
          <li key={s.id} aria-current={state === "current" ? "step" : undefined} className="flex min-w-0 flex-1 items-start gap-3 sm:flex-col sm:gap-2">
            <div className="flex items-center gap-2 sm:w-full">
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
                  state === "done" && "border-success bg-success text-white",
                  state === "current" && "border-primary bg-primary text-primary-foreground",
                  state === "upcoming" && "bg-background text-muted-foreground",
                )}
              >
                {state === "done" ? <CheckIcon aria-hidden className="size-3.5" /> : i + 1}
              </span>
              {i < steps.length - 1 && <span aria-hidden className={cn("hidden h-px flex-1 sm:block", i < current ? "bg-success" : "bg-border")} />}
            </div>
            <div className="min-w-0">
              <p className={cn("text-sm font-medium", state === "upcoming" && "text-muted-foreground")}>
                {s.label}
                <span className="sr-only">{state === "done" ? " (done)" : state === "current" ? " (current step)" : " (not started)"}</span>
              </p>
              {s.description && <p className="text-xs text-muted-foreground">{s.description}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
