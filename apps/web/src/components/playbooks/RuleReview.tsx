"use client";

import { useState } from "react";
import { CheckIcon, FileTextIcon, Loader2Icon, PencilIcon, SparklesIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge, Tag } from "@/components/ds";
import { playbooksErrorMessage, type Playbook, type Rule } from "@/lib/api/playbooks-api";
import { useReviewRule } from "@/hooks/usePlaybooks";
import { RuleDialog } from "./RuleDialog";

/** What the SOP says: the document, its version, and the exact quote the rule was made from. */
export function SourceQuote({ rule }: { rule: Rule }) {
  if (!rule.source) return null;
  return (
    <figure className="space-y-1.5 rounded-md border-l-2 border-primary/50 bg-muted/30 px-3 py-2" data-testid="source-quote">
      <blockquote className="text-sm leading-6">&ldquo;{rule.source.quote}&rdquo;</blockquote>
      <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <FileTextIcon aria-hidden className="size-3.5" /> {rule.source.doc_title} <span aria-hidden>·</span> version {rule.source.doc_version}
        {rule.sop_removed ? <StatusBadge tone="danger">SOP removed</StatusBadge> : rule.sop_changed ? <StatusBadge tone="warning" data-testid="sop-changed">SOP changed since this rule was made</StatusBadge> : null}
      </figcaption>
    </figure>
  );
}

/** One rule that was compiled from an SOP and waits for a person: Accept, Edit, or Dismiss. Nothing it proposes happens before it is accepted and the playbook is on. */
export function RuleReviewCard({ playbook, rule, canEdit }: { playbook: Playbook; rule: Rule; canEdit: boolean }) {
  const review = useReviewRule(playbook.id);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <article className="space-y-3 rounded-lg border bg-card p-4" data-testid="review-card" aria-label={rule.title}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold">{rule.title}</h4>
        <Tag><SparklesIcon aria-hidden className="size-3" /> From your SOP</Tag>
        <StatusBadge tone="warning">Needs your review</StatusBadge>
      </div>
      <SourceQuote rule={rule} />
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[7rem_1fr]">
        <dt className="text-muted-foreground">When</dt>
        <dd>{rule.trigger_label}, <span className="text-muted-foreground">{rule.delay_text}</span></dd>
        {rule.conditions_text.length > 0 && (<><dt className="text-muted-foreground">Only when</dt><dd>{rule.conditions_text.join("; ")}</dd></>)}
        <dt className="text-muted-foreground">Then proposes</dt>
        <dd><ul className="list-disc space-y-0.5 pl-4">{rule.actions_text.map((t, i) => <li key={i}>{t}</li>)}</ul></dd>
        <dt className="text-muted-foreground">Who approves</dt>
        <dd>{rule.who_approves}</dd>
      </dl>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ ruleId: rule.id, decision: "accept" })} data-testid="accept-rule">{review.isPending ? <Loader2Icon className="animate-spin" /> : <CheckIcon />} Accept</Button>
          <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => { setError(null); setEditing(true); }}><PencilIcon /> Edit</Button>
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => review.mutate({ ruleId: rule.id, decision: "dismiss" })} data-testid="dismiss-rule"><XIcon /> Dismiss</Button>
        </div>
      ) : <p className="text-xs text-muted-foreground">Only admins and owners can accept or dismiss rules.</p>}
      <RuleDialog
        open={editing} onOpenChange={setEditing} rule={rule} canEdit={canEdit} accept saving={review.isPending} error={error}
        onSave={(b) => review.mutate({ ruleId: rule.id, decision: "accept", edits: b }, { onSuccess: () => setEditing(false), onError: (e) => setError(playbooksErrorMessage(e)) })}
      />
    </article>
  );
}
