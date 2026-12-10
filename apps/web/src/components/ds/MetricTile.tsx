import type { ReactNode } from "react";
import { ArrowDownIcon, ArrowRightIcon, ArrowUpIcon, InfoIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./StatusBadge";
import type { Delta, RateStat } from "@/lib/metrics";
import { formatPercent } from "@/lib/metrics";

export type MetricState = "ready" | "loading" | "unavailable" | "error";

/**
 * A KPI tile. The value is large, the line under it says where it comes from ("41 of 120"), and there is a tooltip with
 * the definition. Honest states: loading is a skeleton, "unavailable" says "Not enough data" (a dash, never a zero), and an
 * error says so and offers Retry (a failed call is never shown as 0). Deltas are passed in already vetted (see countDelta).
 */
export function MetricTile({
  label,
  value,
  detail,
  definition,
  delta,
  directional = false,
  window,
  state = "ready",
  unavailableText = "Not enough data yet",
  onRetry,
  className,
}: {
  label: string;
  value?: ReactNode;
  /** The line under the value: "41 of 120 invites", "2 campaigns sending". */
  detail?: ReactNode;
  /** What this number counts and over which range; shown in a tooltip. */
  definition?: string;
  delta?: Delta | null;
  /** Fewer than 20 events behind the number. */
  directional?: boolean;
  /** The period the number covers ("Last 7 days", "All time", "Now"); shown on the label row in every state. */
  window?: string;
  state?: MetricState;
  unavailableText?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-4", className)}>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-muted-foreground">
        <span>{label}</span>
        {definition && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label={`What ${label} means`} className="rounded-full text-muted-foreground hover:text-foreground">
                <InfoIcon className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">{definition}</TooltipContent>
          </Tooltip>
        )}
        {window && <span className="ml-auto whitespace-nowrap font-normal" data-testid="metric-window">{window}</span>}
      </div>
      {state === "loading" ? (
        <div className="space-y-2 pt-1" aria-busy="true" aria-label={`${label} is loading`}>
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-4 w-28" />
        </div>
      ) : state === "error" ? (
        <div className="pt-1" role="alert">
          <p className="text-sm font-medium text-danger-fg">Could not load</p>
          {onRetry && (
            <button type="button" onClick={onRetry} className="mt-1 text-xs font-medium text-primary hover:underline">
              Retry
            </button>
          )}
        </div>
      ) : state === "unavailable" ? (
        <div className="pt-1">
          <p className="text-2xl font-semibold leading-8 text-muted-foreground" aria-label="No value">
            -
          </p>
          <p className="text-xs text-muted-foreground">{unavailableText}</p>
        </div>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <p className="text-2xl font-semibold leading-8 tabular-nums">{value}</p>
            {delta && <DeltaChip delta={delta} />}
          </div>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {detail && <span className="tabular-nums">{detail}</span>}
            {directional && <StatusBadge tone="neutral" dot={false} className="h-4 px-1.5">Directional</StatusBadge>}
          </p>
        </>
      )}
    </div>
  );
}

function DeltaChip({ delta }: { delta: Delta }) {
  const Icon = delta.direction === "up" ? ArrowUpIcon : delta.direction === "down" ? ArrowDownIcon : ArrowRightIcon;
  return (
    <span className="inline-flex items-center gap-0.5 text-xs font-medium tabular-nums text-muted-foreground" title="Compared with the previous period">
      <Icon aria-hidden className="size-3" />
      {delta.label}
      <span className="sr-only"> compared with the previous period</span>
    </span>
  );
}

/** A tile for a rate: percent as the value, "n of N" as the detail, directional under 20 events, a dash when there is no data. */
export function RateTile({ label, rate, definition, window, state, onRetry, className }: { label: string; rate: RateStat; definition?: string; window?: string; state?: MetricState; onRetry?: () => void; className?: string }) {
  return (
    <MetricTile
      label={label}
      value={formatPercent(rate)}
      detail={rate.empty ? undefined : rate.detail}
      directional={rate.directional}
      definition={definition}
      window={window}
      state={state ?? (rate.empty ? "unavailable" : "ready")}
      onRetry={onRetry}
      className={className}
    />
  );
}
