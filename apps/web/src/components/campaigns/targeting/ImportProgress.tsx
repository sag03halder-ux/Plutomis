import type { ReactNode } from "react";
import { CheckCircle2Icon, ClockIcon, Loader2Icon, XCircleIcon } from "lucide-react";
import { StatusBadge } from "@/components/ds/StatusBadge";
import type { Tone } from "@/components/ds/tone";
import { formatCount } from "./targeting-model";
import { cn } from "@/lib/utils";

export type ImportState = "pending" | "in_progress" | "completed" | "failed";

const META: Record<ImportState, { label: string; tone: Tone; bar: string; Icon: typeof ClockIcon }> = {
  pending: { label: "Waiting to start", tone: "neutral", bar: "bg-neutral", Icon: ClockIcon },
  in_progress: { label: "Importing", tone: "info", bar: "bg-primary", Icon: Loader2Icon },
  completed: { label: "Import complete", tone: "success", bar: "bg-success", Icon: CheckCircle2Icon },
  failed: { label: "Import failed", tone: "danger", bar: "bg-danger", Icon: XCircleIcon },
};

/** Maps what the API stores (`idle`, `in_progress`, `completed`, `failed`, null) to a state, or null when there is nothing to show. */
export function importStateOf(status: string | null | undefined): ImportState | null {
  if (status === "in_progress" || status === "pending" || status === "completed" || status === "failed") return status;
  return null;
}

/**
 * The state of an import in one card: a status chip, a bar with the numbers, the last error in words and a slot for Retry or
 * Dismiss. Shows only what it is given; with no target it shows an indeterminate bar rather than a made-up percentage.
 */
export function ImportProgress({
  state,
  imported,
  target,
  percent,
  error,
  actions,
  compact = false,
  className,
}: {
  state: ImportState;
  imported?: number | null;
  target?: number | null;
  /** 0 to 100 when the server gives one; otherwise worked out from imported and target. */
  percent?: number | null;
  error?: string | null;
  actions?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const m = META[state];
  const derived = typeof percent === "number" ? percent : typeof imported === "number" && typeof target === "number" && target > 0 ? (imported / target) * 100 : null;
  const pct = derived === null ? null : Math.min(100, Math.max(0, Math.round(derived)));
  const known = state === "completed" ? 100 : pct;
  return (
    <div className={cn("rounded-lg border bg-card p-3 md:p-4", className)} aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge tone={m.tone} dot={false} pulse={false}>
          <m.Icon aria-hidden className={cn("size-3", state === "in_progress" && "animate-spin motion-reduce:animate-none")} /> {m.label}
        </StatusBadge>
        {known !== null && <span className="text-sm font-semibold tabular-nums">{known}%</span>}
      </div>
      <div
        className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label="Import progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known ?? undefined}
      >
        <div
          className={cn("h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none", m.bar, known === null && state === "in_progress" && "w-1/3 animate-pulse motion-reduce:animate-none")}
          style={known === null ? undefined : { width: `${known}%` }}
        />
      </div>
      {!compact && (
        <p className="mt-2 text-xs text-muted-foreground tabular-nums">
          {typeof imported === "number" && typeof target === "number" && target > 0
            ? `${formatCount(imported)} of ${formatCount(target)} people`
            : typeof imported === "number"
              ? `${formatCount(imported)} people so far`
              : state === "in_progress"
                ? "This runs in the background. You can leave this page."
                : null}
        </p>
      )}
      {state === "failed" && error && <p className="mt-2 break-words text-sm text-danger-fg">{error}</p>}
      {actions && <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
