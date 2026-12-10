import type { ReactNode } from "react";
import { Loader2Icon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ds/StatusBadge";
import type { Tone } from "@/components/ds/tone";
import { InlineNotice } from "./InlineNotice";
import { SetupStep } from "./SetupStep";
import { cn } from "@/lib/utils";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  completed: { label: "Up to date", tone: "success" },
  in_progress: { label: "Running", tone: "info" },
  failed: { label: "Failed", tone: "danger" },
  pending: { label: "Waiting", tone: "neutral" },
  idle: { label: "Not run yet", tone: "neutral" },
};

export function statusChip(status: string | null | undefined) {
  return STATUS[status || "idle"] ?? { label: status || "Not run yet", tone: "neutral" as Tone };
}

/**
 * The whole "add people" screen for the sources that need no filters: incoming invitations, existing connections, sent
 * requests and feed automation. An account, when it was last run and how it went, one primary action, the last error.
 * The caller supplies the handlers and the busy flags from its own state; this only draws them.
 */
export function SourcePanel({
  title,
  description,
  account,
  stats,
  status,
  statusText,
  actionLabel,
  actionBusyLabel,
  ActionIcon,
  busy,
  disabled,
  disabledReason,
  onAction,
  error,
  note,
  children,
  className,
}: {
  title: string;
  description: ReactNode;
  /** The account picker (or a locked account line). */
  account?: ReactNode;
  /** Small facts: Last synced, People in this list. */
  stats?: Array<{ label: string; value: ReactNode }>;
  status?: string | null;
  /** Text for the status row ("Last synced Jan 3, 10:20"). */
  statusText?: ReactNode;
  actionLabel: string;
  actionBusyLabel: string;
  ActionIcon: LucideIcon;
  busy: boolean;
  disabled?: boolean;
  /** Said under the button when it is disabled for a reason the person can fix. */
  disabledReason?: string | null;
  onAction: () => void;
  error?: string | null;
  note?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const chip = statusChip(status);
  return (
    <div className={cn("mx-auto max-w-3xl space-y-4", className)}>
      <SetupStep step={1} title={title} description={description}>
        <div className="space-y-5">
          {account}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Status</p>
              <p className="text-xs text-muted-foreground">{statusText}</p>
            </div>
            <StatusBadge tone={chip.tone} pulse={status === "in_progress"}>
              {chip.label}
            </StatusBadge>
          </div>
          {stats && stats.length > 0 && (
            <dl className="grid grid-cols-2 gap-3">
              {stats.map((s) => (
                <div key={s.label} className="rounded-lg border p-3">
                  <dt className="text-xs text-muted-foreground">{s.label}</dt>
                  <dd className="mt-0.5 text-sm font-medium tabular-nums">{s.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {error && (
            <InlineNotice tone="danger" title="The last run failed">
              {error}
            </InlineNotice>
          )}
          <div className="space-y-2">
            <Button type="button" onClick={onAction} disabled={busy || disabled} className="w-full sm:w-auto max-sm:h-11">
              {busy ? <Loader2Icon className="animate-spin motion-reduce:animate-none" aria-hidden /> : <ActionIcon aria-hidden />}
              {busy ? actionBusyLabel : actionLabel}
            </Button>
            {disabled && !busy && disabledReason && <p className="text-xs text-muted-foreground">{disabledReason}</p>}
          </div>
          {note && <p className="text-xs text-muted-foreground">{note}</p>}
          {children}
        </div>
      </SetupStep>
    </div>
  );
}
