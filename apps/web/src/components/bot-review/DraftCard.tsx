/**
 * One draft waiting for a person: who wrote, their last messages, the draft, the sources it used, the check result and the three
 * decisions (approve, edit and send, reject). Nothing here sends by itself: every button is a person's decision.
 */
import { safeLinkedInUrl } from "@/lib/safe-link";
import { useState } from "react";
import { CheckCircle2Icon, ExternalLinkIcon, FileTextIcon, TriangleAlertIcon, XCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { QualifiedMark } from "@/components/funnel/QualifiedMark";
import { Textarea } from "@/components/ui/textarea";
import type { DraftView } from "@/lib/api/bot-api";
import { auditHeadline, failedChecks, intentLabel, leadMessages, timeAgo } from "@/lib/bot-queue";
import { RISK_LABEL, riskReasonLines } from "@/lib/bot-autonomy";
import { SOURCE_TYPE_LABEL } from "@/lib/bot";
import { SchedulingPanel } from "./SchedulingPanel";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { cn } from "@/lib/utils";

export interface DraftCardActions {
  approve: (id: string) => void;
  sendEdited: (id: string, text: string) => void;
  reject: (draft: DraftView) => void;
  busy: boolean;
}

export function AuditLine({ audit }: { audit: DraftView["audit"] }) {
  const head = auditHeadline(audit);
  const bad = failedChecks(audit);
  const Icon = head.tone === "ok" ? CheckCircle2Icon : head.tone === "bad" ? XCircleIcon : TriangleAlertIcon;
  return (
    <div className="space-y-1.5">
      <p
        className={cn(
          "flex items-center gap-1.5 text-sm font-medium",
          head.tone === "ok" && "text-emerald-700 dark:text-emerald-300",
          head.tone === "warn" && "text-amber-700 dark:text-amber-300",
          head.tone === "bad" && "text-destructive",
        )}
      >
        <Icon className="size-4 shrink-0" aria-hidden />
        {head.text}
      </p>
      {bad.length > 0 && (
        <ul className="space-y-0.5 pl-5 text-sm text-muted-foreground">
          {bad.map((c) => (
            <li key={c.id} className="list-disc">{c.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SourceChips({ sources }: { sources: DraftView["sources"] }) {
  if (sources.length === 0) return <p className="text-sm text-muted-foreground">No sources used. This reply does not state facts from your knowledge.</p>;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Sources used">
      {sources.map((s) => (
        <li key={`${s.source_type}:${s.source_id}:${s.ref}`}>
          <Badge variant="secondary" className="max-w-[18rem] gap-1.5 truncate font-normal" title={`${SOURCE_TYPE_LABEL[s.source_type as keyof typeof SOURCE_TYPE_LABEL] ?? s.source_type}: ${s.title}`}>
            <FileTextIcon className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{s.title}</span>
          </Badge>
        </li>
      ))}
    </ul>
  );
}

export function DraftCard({ draft, selected, onSelect, actions }: { draft: DraftView; selected: boolean; onSelect: (v: boolean) => void; actions: DraftCardActions }) {
  const { canWrite } = useWorkspaceRole();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(draft.draft_text);
  const pending = draft.status === "pending";
  const msgs = leadMessages(draft, 3);
  const who = draft.lead.name || "A lead";
  const sub = [draft.lead.headline, draft.lead.company].filter(Boolean).join(", ");
  const edited = text.trim() !== draft.draft_text.trim();

  return (
    <article className="rounded-xl border bg-card" aria-label={`Draft reply for ${who}`}>
      <header className="flex flex-wrap items-start gap-3 border-b px-4 py-3">
        {pending && <Checkbox checked={selected} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Select the draft for ${who}`} className="mt-1" />}
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">
            {who}
            {safeLinkedInUrl(draft.lead.profile_url) && (
              <a href={safeLinkedInUrl(draft.lead.profile_url) ?? undefined} target="_blank" rel="noreferrer" className="inline-flex items-center text-muted-foreground hover:text-foreground" aria-label={`Open ${who} on LinkedIn`}>
                <ExternalLinkIcon className="size-3.5" aria-hidden />
              </a>
            )}
          </p>
          {sub && <p className="truncate text-sm text-muted-foreground">{sub}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">{intentLabel(draft.intent)}</Badge>
          {draft.campaign && <Badge variant="secondary" className="max-w-[12rem] truncate font-normal">{draft.campaign.name}</Badge>}
          {!draft.clean && pending && <Badge variant="outline" className="border-amber-300 text-amber-800 dark:border-amber-500/40 dark:text-amber-200">Needs a look</Badge>}
          {draft.status === "auto_sent" && <Badge variant="secondary">Sent automatically</Badge>}
          <span className="text-xs text-muted-foreground">{timeAgo(draft.created_at)}</span>
        </div>
      </header>

      <div className="space-y-4 px-4 py-4">
        {msgs.length > 0 && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Their last {msgs.length === 1 ? "message" : "messages"}</h3>
            <div className="space-y-1.5">
              {msgs.map((m, i) => (
                <p key={i} className="max-w-prose whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{m.text}</p>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{pending ? (draft.kind === "reminder" ? "Draft reminder" : draft.kind === "rebook" ? "Draft message" : draft.kind === "followup" ? "Draft follow-up" : "Draft reply") : draft.final_text ? "Sent" : "Draft reply"}</h3>
          {editing && pending ? (
            <Textarea aria-label="Edit the reply" rows={4} maxLength={1500} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          ) : (
            <p className="max-w-prose whitespace-pre-wrap rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm">{draft.final_text ?? draft.draft_text}</p>
          )}
          {draft.disclosure_added && <p className="text-xs text-muted-foreground">The last line is the AI disclosure you chose to add to the first message.</p>}
        </div>

        {draft.scheduling && <SchedulingPanel scheduling={draft.scheduling} />}

        <div className="grid gap-4 sm:grid-cols-2">
          {!draft.scheduling && (
            <div className="space-y-1.5">
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Sources</h3>
              <SourceChips sources={draft.sources} />
            </div>
          )}
          <div className="space-y-1.5">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Checks</h3>
            <AuditLine audit={draft.audit} />
          </div>
        </div>

        {draft.lead.id && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Qualified</h3>
            <QualifiedMark leadId={draft.lead.id} canWrite={canWrite} compact />
          </div>
        )}

        {pending && draft.risk_level && draft.risk_level !== "low" && (
          <div className="space-y-1 rounded-lg border bg-muted/30 px-3 py-2.5" data-testid="risk-note">
            <p className="text-sm font-medium">{RISK_LABEL[draft.risk_level]}: Assist did not send this by itself</p>
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
              {riskReasonLines(draft).map((line) => <li key={line}>{line}</li>)}
            </ul>
          </div>
        )}
        {pending && draft.auto_note && !draft.risk_reasons.length && <p className="text-sm text-muted-foreground" data-testid="auto-note">{draft.auto_note}</p>}
        {pending && draft.auto_note && draft.risk_reasons.length > 0 && draft.risk_level === "low" && <p className="text-sm text-muted-foreground" data-testid="auto-note">{draft.auto_note}</p>}
        {draft.last_error && pending && <p role="alert" className="text-sm text-destructive">The last try did not go out: {draft.last_error}</p>}
        {!pending && (
          <p className="text-sm text-muted-foreground">
            {draft.status === "approved" && "Approved and sent."}
            {draft.status === "edited_sent" && "Edited and sent."}
            {draft.status === "auto_sent" && "Sent by the bot by itself (Assist), because it was low risk and every check was clean."}
            {draft.status === "rejected" && `Rejected${draft.reject_reason ? `: ${draft.reject_reason}` : "."}`}
            {draft.status === "expired" && `Expired${draft.expire_reason ? ` (${draft.expire_reason.replace(/^gate:/, "").replace(/_/g, " ")})` : ""}. Nothing was sent.`}
            {draft.status === "sending" && "Sending now."}
          </p>
        )}
      </div>

      {pending && (
        <footer className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
          {editing ? (
            <>
              <Button disabled={actions.busy || text.trim().length < 2} onClick={() => actions.sendEdited(draft.id, text.trim())}>
                {edited ? "Send my edit" : "Send"}
              </Button>
              <Button variant="ghost" disabled={actions.busy} onClick={() => { setEditing(false); setText(draft.draft_text); }}>
                Cancel edit
              </Button>
            </>
          ) : (
            <>
              <Button disabled={actions.busy} onClick={() => actions.approve(draft.id)}>Approve and send</Button>
              <Button variant="outline" disabled={actions.busy} onClick={() => setEditing(true)}>Edit and send</Button>
            </>
          )}
          <Button variant="ghost" className="ml-auto text-muted-foreground" disabled={actions.busy} onClick={() => actions.reject(draft)}>
            Reject
          </Button>
        </footer>
      )}
    </article>
  );
}
