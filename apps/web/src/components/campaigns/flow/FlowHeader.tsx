"use client";

/** The top of the Campaign Flow tab: who sends, what kind of campaign this is, how many steps are on, and the save state. */
import { Check, Loader2 } from "lucide-react";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { Tag } from "@/components/ds/StatusBadge";
import { Skeleton } from "@/components/ui/skeleton";

export type SaveState = "idle" | "saving" | "saved";

export function FlowHeader({
  title,
  subtitle,
  typeLabel,
  typeDescription,
  accountName,
  accountPicture,
  showAccount,
  on,
  total,
  saveState,
}: {
  title: string;
  subtitle: string;
  typeLabel: string;
  typeDescription: string;
  accountName?: string | null;
  accountPicture?: string | null;
  showAccount: boolean;
  on: number;
  total: number;
  saveState: SaveState;
}) {
  return (
    <header className="rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 items-start gap-3">
          {showAccount && accountName && <PersonAvatar name={accountName} src={accountPicture} className="size-11" />}
          <div className="min-w-0">
            <h2 className="text-lg font-semibold leading-7 tracking-tight">{title}</h2>
            <p className="text-sm text-muted-foreground">{subtitle}</p>
            {showAccount && accountName && <p className="mt-1 truncate text-xs text-muted-foreground">Sends from {accountName}</p>}
          </div>
        </div>
        <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
          {/* Space is reserved, so "Saving" appearing never moves anything. */}
          <span className="inline-flex h-6 min-w-[5.5rem] items-center justify-end gap-1.5 text-xs text-muted-foreground" role="status" aria-live="polite">
            {saveState === "saving" && (
              <>
                <Loader2 className="size-3 animate-spin" aria-hidden /> Saving
              </>
            )}
            {saveState === "saved" && (
              <>
                <Check className="size-3 text-success" aria-hidden /> Saved
              </>
            )}
          </span>
          {total > 0 && (
            <span className="text-sm tabular-nums text-muted-foreground">
              <span className="font-semibold text-foreground">{on}</span> of {total} steps on
            </span>
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
        <Tag>{typeLabel}</Tag>
        <span className="text-sm text-muted-foreground">{typeDescription}</span>
      </div>
    </header>
  );
}

/** The shape of the timeline while the steps are being built. */
export function FlowSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading the campaign flow">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex gap-4">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <Skeleton className="h-28 flex-1 rounded-xl" />
        </div>
      ))}
    </div>
  );
}
