"use client";

import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { CheckIcon, ExternalLinkIcon, FileTextIcon, MessageSquareQuoteIcon, ShieldAlertIcon, SlidersHorizontalIcon, SparklesIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusBadge, Tag, toneBorder, type Tone } from "@/components/ds";
import type { Proposal, ProposalKind, ProposalStatus } from "@/lib/api/learning-api";
import { cn } from "@/lib/utils";
import { DiffView } from "./DiffView";

export const KIND_ICON: Record<ProposalKind, typeof FileTextIcon> = {
  sop_edit: FileTextIcon, new_objection_answer: MessageSquareQuoteIcon, new_faq: MessageSquareQuoteIcon, playbook_rule_tweak: SlidersHorizontalIcon, template_edit: SparklesIcon, profile_red_line: ShieldAlertIcon,
};
export const STATUS_TONE: Record<ProposalStatus, Tone> = { proposed: "info", accepted: "success", dismissed: "neutral", stale: "warning" };
export const STATUS_LABEL: Record<ProposalStatus, string> = { proposed: "Waiting for you", accepted: "Accepted", dismissed: "Dismissed", stale: "Out of date" };
const WHERE: Record<ProposalKind, string> = {
  sop_edit: "Added to the end of the document as a suggestion. The document is not edited until you accept.",
  new_objection_answer: "Added to the bot's knowledge, switched off. You turn it on in the Bot page.",
  new_faq: "Added to the bot's knowledge, switched off. You turn it on in the Bot page.",
  playbook_rule_tweak: "Changes one value of the rule. Its autonomy and everything else stay.",
  template_edit: "Saved as a new version of the template. Campaigns that copied the old text keep it.",
  profile_red_line: "Added to the Business profile's red lines, which the reply bot and content setup follow.",
};
const SOURCE_LABEL: Record<Proposal["source"], string> = { weekly: "Weekly scan", manual: "Scan you started", agent: "Pluto", experiment: "Experiment result" };

/** A rule tweak that changes a number (the wait before it runs, the cooldown) reads as a sentence, not as a text diff. */
export const isValueChange = (p: Proposal) => p.kind === "playbook_rule_tweak" && p.diff.field !== "action_text";
export function ValueChange({ p }: { p: Proposal }) {
  return (
    <p className="rounded-md border bg-background px-3 py-2 text-sm">
      {p.diff.field === "delay_minutes" ? "Wait before it runs" : "Cooldown between runs"}: <span className="font-medium tabular-nums line-through text-muted-foreground">{p.diff.before} {p.diff.unit}</span>
      {" "}to <span className="font-medium tabular-nums">{p.diff.after} {p.diff.unit}</span>
    </p>
  );
}

/**
 * One improvement proposal: what it is and where it goes, the exact change as a diff, why (the repeated signals it rests on, with counts) and the buttons.
 * Accept is for admins and owners, Dismiss for members and up. Nothing is applied until Accept; a dismissed idea does not return for 30 days.
 */
export function ProposalCard({ p, canAccept, canDismiss, selected, onSelect, onAccept, onDismiss, busy }: {
  p: Proposal;
  canAccept: boolean;
  canDismiss: boolean;
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  onAccept: (p: Proposal) => void;
  onDismiss: (p: Proposal) => void;
  busy: boolean;
}) {
  const Icon = KIND_ICON[p.kind];
  const open = p.status === "proposed";
  const decided = p.status === "accepted" || p.status === "dismissed";
  return (
    <article className={cn("space-y-3 rounded-lg border bg-card p-4", p.status === "stale" && toneBorder.warning, decided && "bg-muted/30")} aria-label={p.title}>
      <div className="flex items-start gap-3">
        {open && onSelect && <Checkbox checked={!!selected} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Select ${p.title}`} className="mt-1" />}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <Tag><Icon className="size-3" aria-hidden /> {p.kind_label}</Tag>
            <StatusBadge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</StatusBadge>
            {p.target.label && <span className="truncate text-xs text-muted-foreground">for {p.target.label}</span>}
          </div>
          <h4 className="text-sm font-semibold leading-snug">{p.title}</h4>
          {p.rationale && <p className="text-sm text-muted-foreground">{p.rationale}</p>}
        </div>
      </div>

      {isValueChange(p) ? (
        <ValueChange p={p} />
      ) : (
        <DiffView lines={p.lines} label={`Change for ${p.title}`} />
      )}
      <p className="text-xs text-muted-foreground">{WHERE[p.kind]}</p>

      {p.signals.length > 0 && (
        <div className="space-y-1.5 rounded-md bg-muted/40 px-3 py-2">
          <p className="text-xs font-medium">Why: this came up</p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {p.signals.slice(0, 4).map((s) => (
              <li key={s.id} className="flex gap-2"><span className="shrink-0 tabular-nums font-medium text-foreground">{s.count} times</span><span className="min-w-0 break-words">{s.summary}</span></li>
            ))}
          </ul>
          {p.evidence_total > 0 && <p className="text-xs text-muted-foreground">{p.evidence_total} {p.evidence_total === 1 ? "record" : "records"} behind it. Names, emails, links and numbers were removed.</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {open && (
          <>
            <Button size="sm" onClick={() => onAccept(p)} disabled={!canAccept || busy} title={canAccept ? undefined : "Admins and owners accept proposals"}><CheckIcon /> Accept</Button>
            <Button size="sm" variant="outline" onClick={() => onDismiss(p)} disabled={!canDismiss || busy}><XIcon /> Dismiss</Button>
            {!canAccept && <span className="text-xs text-muted-foreground">An admin or owner accepts.</span>}
          </>
        )}
        {p.status === "stale" && canDismiss && <Button size="sm" variant="outline" onClick={() => onDismiss(p)} disabled={busy}><XIcon /> Dismiss</Button>}
        {p.open_url && (
          <Button asChild size="sm" variant="ghost"><Link to={p.open_url}>{p.kind === "sop_edit" ? "Open the document" : "Open"} <ExternalLinkIcon /></Link></Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {SOURCE_LABEL[p.source]}{p.created_at ? `, ${formatDistanceToNow(new Date(p.created_at), { addSuffix: true })}` : ""}
          {decided && p.decided_at ? `. ${p.status === "accepted" ? "Accepted" : "Dismissed"} ${formatDistanceToNow(new Date(p.decided_at), { addSuffix: true })}` : ""}
          {p.status === "stale" && p.note ? `. ${p.note}` : ""}
        </span>
      </div>
    </article>
  );
}
