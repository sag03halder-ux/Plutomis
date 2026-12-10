"use client";

import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { BellOffIcon, ExternalLinkIcon, RotateCcwIcon, WrenchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusBadge, Tag, toneBorder } from "@/components/ds";
import type { Finding } from "@/lib/api/brain-check-api";
import { cn } from "@/lib/utils";
import { SEVERITY_LABEL, SEVERITY_TONE } from "./format";

function Quote({ label, quote, source }: { label: string; quote: string; source?: { doc_id: string; doc_title: string; doc_version: number } | null }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <blockquote className="border-l-2 border-primary/40 pl-3 text-sm leading-relaxed break-words">{quote}</blockquote>
      {source && (
        <Link to={`/docs/${source.doc_id}`} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
          {source.doc_title} (version {source.doc_version}) <ExternalLinkIcon className="size-3" />
        </Link>
      )}
    </div>
  );
}

/**
 * One finding: the severity, what is wrong in a sentence, the evidence on both sides (what your SOP or profile says, and what your setup says with a link
 * to it), and the buttons: Fix when a one click fix exists, Snooze, Dismiss. Dismissed, snoozed and fixed findings show how and offer Reopen.
 */
export function FindingCard({ f, canRun, canApply, onFix, onDismiss, onSnooze, onReopen, busy }: {
  f: Finding;
  canRun: boolean;
  canApply: boolean;
  onFix: (f: Finding) => void;
  onDismiss: (f: Finding) => void;
  onSnooze: (f: Finding, days: number) => void;
  onReopen: (f: Finding) => void;
  busy: boolean;
}) {
  const ev = f.evidence;
  const settled = f.status !== "open";
  return (
    <article id={`finding-${f.id}`} className={cn("space-y-3 rounded-lg border bg-card p-4", f.severity === "high" && !settled && toneBorder.danger, settled && "bg-muted/30")} aria-label={f.title}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <StatusBadge tone={SEVERITY_TONE[f.severity]}>{SEVERITY_LABEL[f.severity]}</StatusBadge>
        <div className="min-w-0 flex-1 space-y-1">
          <h4 className={cn("text-sm font-semibold leading-snug", settled && "text-muted-foreground")}>
            {f.title}
            {f.is_new && !settled && <Tag className="ml-2 align-middle">New</Tag>}
          </h4>
          {f.detail && <p className="text-sm text-muted-foreground">{f.detail}</p>}
        </div>
      </div>

      {(ev.expected || ev.actual) && (
        <div className="grid gap-3 rounded-md border bg-background p-3 md:grid-cols-2 md:gap-5">
          {ev.expected && <Quote label={ev.expected.label} quote={ev.expected.quote} source={ev.expected.source} />}
          {ev.other && <Quote label={ev.other.label} quote={ev.other.quote} source={ev.other.source} />}
          {ev.actual && (
            <div className="min-w-0 space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">{ev.actual.label}</p>
              <p className="rounded bg-muted/60 px-2 py-1.5 text-sm break-words">{ev.actual.text}</p>
              {ev.actual.href && (
                <Link to={ev.actual.href} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">Open it <ExternalLinkIcon className="size-3" /></Link>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {f.status === "open" ? (
          <>
            {f.fix && (
              <Button size="sm" onClick={() => onFix(f)} disabled={!canApply || busy} title={canApply ? undefined : "Only workspace admins and owners can apply fixes"}>
                <WrenchIcon /> {f.fix.label}
              </Button>
            )}
            {canRun && (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="outline" disabled={busy}><BellOffIcon /> Snooze</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {[[1, "1 day"], [7, "1 week"], [30, "30 days"]].map(([d, l]) => (
                      <DropdownMenuItem key={d} onSelect={() => onSnooze(f, d as number)}>{l}</DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button size="sm" variant="ghost" onClick={() => onDismiss(f)} disabled={busy}><XIcon /> Dismiss</Button>
              </>
            )}
            {f.fix && !canApply && <span className="text-xs text-muted-foreground">Ask an admin to apply the fix.</span>}
          </>
        ) : (
          <>
            <Tag>{f.status === "snoozed" && f.snoozed_until ? `Snoozed until ${new Date(f.snoozed_until).toLocaleDateString()}` : f.status === "dismissed" ? "Dismissed" : "Fixed"}</Tag>
            {f.resolved_at && f.status === "fixed" && <span className="text-xs text-muted-foreground">{formatDistanceToNow(new Date(f.resolved_at), { addSuffix: true })}</span>}
            {canRun && f.status !== "fixed" && <Button size="sm" variant="ghost" onClick={() => onReopen(f)} disabled={busy}><RotateCcwIcon /> Reopen</Button>}
          </>
        )}
      </div>
    </article>
  );
}
