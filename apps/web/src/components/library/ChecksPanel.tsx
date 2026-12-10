"use client";

import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { channelLimit, counterState, type Check } from "@/lib/template-variables";

/** The counter under the text: how long it is against the limit of the channel, and which limit that is. */
export function CharCounter({ length, type }: { length: number; type: string }) {
  const limit = channelLimit(type);
  const state = counterState(length, limit);
  return (
    <p className={cn("text-xs tabular-nums", state === "ok" && "text-muted-foreground", state === "warn" && "text-amber-700 dark:text-amber-400", state === "over" && "font-medium text-destructive")} aria-live="polite">
      {length.toLocaleString()} / {limit.hard.toLocaleString()} characters
      <span className="text-muted-foreground"> ({limit.label}{limit.soft ? `, ${limit.soft} on free accounts` : ""})</span>
    </p>
  );
}

const ICON = { error: AlertCircle, warn: AlertTriangle, info: Info } as const;
const TONE = { error: "text-destructive", warn: "text-amber-700 dark:text-amber-400", info: "text-muted-foreground" } as const;

interface Props {
  checks: Check[];
  coverage?: { token: string; empty: number; of: number }[];
  onFix: (fix: { from: string; to: string }) => void;
  disabled?: boolean;
}

/** The checks run while typing. Each says what is wrong in words and offers the one-click fix when there is one. */
export function ChecksPanel({ checks, coverage = [], onFix, disabled }: Props) {
  const clean = checks.length === 0 && coverage.length === 0;
  return (
    <section aria-label="Checks" className="space-y-2">
      <h3 className="text-sm font-medium">Checks</h3>
      {clean ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><CheckCircle2 className="size-4 text-emerald-600" /> Variables are known, the length fits and nothing looks wrong.</p>
      ) : (
        <ul className="space-y-1.5">
          {checks.map((c) => {
            const Icon = ICON[c.level];
            return (
              <li key={c.id} className="flex items-start gap-2 text-sm">
                <Icon className={cn("mt-0.5 size-4 shrink-0", TONE[c.level])} aria-hidden />
                <span className="min-w-0 flex-1"><span className="sr-only">{c.level === "error" ? "Problem: " : c.level === "warn" ? "Warning: " : "Note: "}</span>{c.message}{c.href && <> <Link to={c.href.to} className="font-medium underline underline-offset-2">{c.href.label}</Link></>}</span>
                {c.fix && <Button type="button" size="sm" variant="outline" className="h-6 shrink-0 px-2 text-xs" disabled={disabled} onClick={() => onFix(c.fix!)}>Fix</Button>}
              </li>
            );
          })}
          {coverage.map((c) => (
            <li key={`cov-${c.token}`} className="flex items-start gap-2 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
              <span><code className="text-xs">{c.token}</code> is empty for {c.empty} of {c.of} people in the preview sample. Those messages would read with a gap.</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
