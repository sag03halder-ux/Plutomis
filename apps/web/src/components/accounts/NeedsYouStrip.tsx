"use client";

import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Problem } from "./types";

/**
 * Only drawn when something is wrong. One row per problem: the account, what happened in plain words, and one button that
 * fixes it. The rows come from the status the API already returns, nothing is guessed.
 */
export function NeedsYouStrip({ problems, busyId, onFix }: { problems: Problem[]; busyId: string | null; onFix: (p: Problem) => void }) {
  if (problems.length === 0) return null;
  return (
    <section aria-labelledby="needs-you-title" className="overflow-hidden rounded-lg border border-warning/40 bg-card">
      <div className="flex items-center gap-2 px-4 pt-3 md:px-5">
        <AlertTriangle aria-hidden className="size-4 text-warning" />
        <h2 id="needs-you-title" className="text-sm font-semibold">
          Needs you
          <span className="ml-1.5 font-normal">({problems.length})</span>
        </h2>
      </div>
      <ul className="divide-y px-4 pb-1 md:px-5">
        {problems.map((p) => {
          const busy = busyId === p.accountId;
          return (
            <li key={p.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">{p.name}</p>
                <p className="text-sm text-foreground">{p.title}</p>
                {p.detail && <p className="text-sm text-muted-foreground">{p.detail}</p>}
              </div>
              <Button size="sm" className="h-9 shrink-0 self-start sm:self-center" disabled={busy} aria-label={`${p.actionLabel} for ${p.name}`} onClick={() => onFix(p)}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                {p.actionLabel}
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
