/** Small pieces every Recruit screen shares: stage and fit badges, the chips input, error and loading states. */
import { useState, type KeyboardEvent } from "react";
import { Lock, X } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { isRecruitOff, type Fit, type Stage } from "@/lib/api/recruit-api";
import { STAGE_LABEL, STAGE_TONE, TIER_LABEL, TIER_TONE } from "@/lib/recruit";
import { cn } from "@/lib/utils";

export function StageBadge({ stage, auto }: { stage: Stage; auto?: boolean }) {
  return (
    <StatusBadge tone={STAGE_TONE[stage]}>
      {STAGE_LABEL[stage]}
      {auto && <span className="sr-only"> (moved by outreach)</span>}
    </StatusBadge>
  );
}

/** The fit as a badge: the tier in words and the score. Colour is never the only signal. */
export function FitBadge({ fit, className }: { fit: Fit | null | undefined; className?: string }) {
  if (!fit) return <StatusBadge tone="neutral" className={className}>No fit yet</StatusBadge>;
  return (
    <StatusBadge tone={TIER_TONE[fit.tier]} className={className}>
      {TIER_LABEL[fit.tier]}
      {fit.tier !== "unknown" && <span className="tabular-nums opacity-80">{fit.score}</span>}
    </StatusBadge>
  );
}

/**
 * A list of short values typed one by one: Enter or comma adds, the cross removes. `label` names the field for screen readers; values are trimmed and
 * case-insensitive duplicates are ignored.
 */
export function ChipsInput({ value, onChange, label, placeholder, max = 15, id, disabled }: { value: string[]; onChange: (next: string[]) => void; label: string; placeholder?: string; max?: number; id?: string; disabled?: boolean }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const parts = draft.split(",").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...value];
    for (const p of parts) if (!next.some((v) => v.toLowerCase() === p.toLowerCase()) && next.length < max) next.push(p.slice(0, 120));
    onChange(next);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
  };
  return (
    <div className={cn("flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring", disabled && "opacity-60")}>
      {value.map((v) => (
        <span key={v} className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs">
          <span className="truncate">{v}</span>
          {!disabled && (
            <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} aria-label={`Remove ${v}`} className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <X className="size-3" aria-hidden />
            </button>
          )}
        </span>
      ))}
      <Input
        id={id}
        value={draft}
        disabled={disabled || value.length >= max}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={add}
        aria-label={label}
        placeholder={value.length >= max ? `Up to ${max}` : value.length ? "Add another" : placeholder}
        className="h-7 min-w-[8rem] flex-1 border-0 px-1 shadow-none focus-visible:ring-0"
      />
    </div>
  );
}

/** A failed load is never shown as an empty list: the suite being off is a calm message, any other failure says so and offers Retry. */
export function RecruitError({ error, what, onRetry }: { error: unknown; what: string; onRetry: () => void }) {
  if (isRecruitOff(error)) {
    return <EmptyState variant="locked" icon={Lock} title="Recruit is not switched on for this workspace" description="Ask the Plutomis team to turn on the Recruit suite for your workspace." className="rounded-xl py-16" />;
  }
  return (
    <InlineNotice tone="danger" title={`Could not load ${what}`} action={<Button variant="outline" size="sm" onClick={onRetry} className="max-sm:h-11">Retry</Button>}>
      {error instanceof Error ? error.message : "Something went wrong. Try again."}
    </InlineNotice>
  );
}

export function RowsSkeleton({ label, count = 4 }: { label: string; count?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-xl border bg-card p-4">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-2/3" /></div>
          <Skeleton className="h-5 w-20 rounded-full" />
        </div>
      ))}
    </div>
  );
}
