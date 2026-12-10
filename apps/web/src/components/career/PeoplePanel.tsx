import { safeLinkedInUrl } from "@/lib/safe-link";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLinkIcon, ListPlusIcon, SendIcon, SparklesIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { toast } from "sonner";
import { InlineNotice } from "@/components/campaigns/targeting";
import { ConfirmDialog, EmptyState, SectionCard, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CONTACT_STATUSES, type Contact, type ContactStatus, type ListResult } from "@/lib/api/career-api";
import { cn } from "@/lib/utils";
import { CONTACT_STATUS_LABEL, ROLE_LABEL, ROLE_ORDER, degreeLabel, noDashes } from "./career-format";
import { useDeleteContact, useFindPeople, usePatchContact, useSaveList, useSendNote, useWriteNote } from "./career-hooks";
import { AiCost, CareerNotice, CopyButton } from "./CareerStates";

export const NOTE_LIMIT = 280;

function ContactRow({ c, canWrite, selected, onSelect }: { c: Contact; canWrite: boolean; selected: boolean; onSelect: (on: boolean) => void }) {
  const patch = usePatchContact();
  const note = useWriteNote();
  const del = useDeleteContact();
  const send = useSendNote();
  const [confirmSend, setConfirmSend] = useState(false);
  const degree = degreeLabel(c.network_distance);
  const draft = c.note_draft;
  return (
    <li className="space-y-3 rounded-lg border bg-card p-3" data-testid="contact">
      <div className="flex items-start gap-3">
        {canWrite && (
          <Checkbox
            checked={selected}
            onCheckedChange={(v) => onSelect(v === true)}
            disabled={!c.profile_url}
            aria-label={`Choose ${c.name} for a list`}
            className="mt-1 max-sm:size-5"
          />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-words font-medium">{c.name}</span>
            {degree && <StatusBadge tone={c.network_distance === 1 ? "success" : "info"}>{degree}</StatusBadge>}
            {c.lead_sheet_id && <Link to={`/lists/${c.lead_sheet_id}`} className="text-xs text-muted-foreground underline-offset-2 hover:underline">In a list</Link>}
          </div>
          {c.headline && <p className="line-clamp-2 break-words text-sm text-muted-foreground">{c.headline}</p>}
          {c.why && <p className="break-words text-xs text-muted-foreground">Why: {noDashes(c.why)}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:pl-7">
        <label className="sr-only" htmlFor={`st-${c.id}`}>Status of {c.name}</label>
        <select
          id={`st-${c.id}`}
          value={c.status}
          disabled={!canWrite || patch.isPending}
          onChange={(e) => patch.mutate({ id: c.id, status: e.target.value as ContactStatus })}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11"
        >
          {CONTACT_STATUSES.map((s) => <option key={s} value={s}>{CONTACT_STATUS_LABEL[s]}</option>)}
        </select>
        {safeLinkedInUrl(c.profile_url) && (
          <Button asChild size="sm" variant="ghost" className="gap-1 max-sm:h-11">
            <a href={safeLinkedInUrl(c.profile_url) ?? undefined} target="_blank" rel="noopener noreferrer" aria-label={`Open the LinkedIn profile of ${c.name} (new tab)`}>Profile <ExternalLinkIcon className="size-3.5" aria-hidden /></a>
          </Button>
        )}
        {canWrite && (
          <Button size="sm" variant="outline" onClick={() => note.mutate(c.id)} disabled={note.isPending} className="gap-1 max-sm:h-11" aria-label={`${draft ? "Draft a new note to" : "Draft a note to"} ${c.name}`}>
            <SparklesIcon className="size-3.5" aria-hidden /> {note.isPending ? "Writing..." : draft ? "New draft" : "Draft a note"}
          </Button>
        )}
        {canWrite && draft && c.status === "to_contact" && (
          <Button size="sm" onClick={() => setConfirmSend(true)} disabled={send.isPending} className="gap-1 max-sm:h-11" aria-label={`Send the note to ${c.name}`}>
            <SendIcon className="size-3.5" aria-hidden /> {send.isPending ? "Sending..." : "Send note"}
          </Button>
        )}
        {canWrite && (
          <Button size="icon" variant="ghost" onClick={() => del.mutate(c.id)} disabled={del.isPending} aria-label={`Remove ${c.name}`} className="size-8 max-sm:size-11"><Trash2Icon className="size-4" aria-hidden /></Button>
        )}
      </div>
      <CareerNotice error={note.error ?? patch.error ?? del.error ?? send.error} onDismiss={() => { note.reset(); patch.reset(); del.reset(); send.reset(); }} />
      {draft && (
        <div className="grid gap-3 rounded-lg bg-muted/40 p-3 sm:ml-7 md:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Connection note</p>
              <span className={cn("text-xs tabular-nums", draft.note.length > NOTE_LIMIT ? "text-danger-fg" : "text-muted-foreground")} aria-label={`${draft.note.length} of ${NOTE_LIMIT} characters`}>{draft.note.length}/{NOTE_LIMIT}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm">{noDashes(draft.note)}</p>
            <CopyButton text={draft.note} what="Note" label="Copy note" />
          </div>
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Message once connected</p>
            <p className="whitespace-pre-wrap break-words text-sm">{noDashes(draft.message)}</p>
            <CopyButton text={draft.message} what="Message" label="Copy message" />
          </div>
        </div>
      )}
      {draft && (
        <ConfirmDialog
          open={confirmSend}
          onOpenChange={setConfirmSend}
          title={`Send this note to ${c.name}?`}
          description="It is sent now as a LinkedIn connection request from your own account, to this one person. You cannot take it back."
          confirmLabel="Send note"
          onConfirm={async () => { await send.mutateAsync(c.id); toast.success(`Note sent to ${c.name}`); }}
        >
          <p className="whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 text-sm" data-testid="send-note-text">{draft.note}</p>
        </ConfirmDialog>
      )}
    </li>
  );
}

/**
 * People: the recruiter, the likely hiring manager, your connections and alumni at the company, with why each one matters. Notes are drafts to copy.
 * Chosen people can become a list, so the normal campaign engine (with its daily caps and checks) reaches them once the person starts a campaign.
 */
export function PeoplePanel({ appId, company, canWrite, contacts }: { appId: string; company: string; canWrite: boolean; contacts: Contact[] }) {
  const find = useFindPeople();
  const save = useSaveList();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<ListResult | null>(null);
  const groups = ROLE_ORDER.map((r) => ({ role: r, items: contacts.filter((c) => c.role === r) })).filter((g) => g.items.length);
  const toggle = (id: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const onFind = () => find.mutate(appId, { onSuccess: (r) => toast.success(r.found ? `Found ${r.found} ${r.found === 1 ? "person" : "people"} at ${company}` : `No one found at ${company} this time`) });
  const onSave = () => save.mutate({ id: appId, contactIds: [...picked] }, { onSuccess: (r) => { setSaved(r); setPicked(new Set()); } });

  return (
    <SectionCard
      title="People to reach"
      description="The hiring team and your warm paths at this company. Uses up to 4 LinkedIn lookups, only with your own account."
      actions={canWrite ? <Button size="sm" variant={contacts.length ? "outline" : "default"} onClick={onFind} disabled={find.isPending} className="gap-1.5 max-sm:h-11"><UsersIcon className="size-4" aria-hidden /> {find.isPending ? "Looking..." : contacts.length ? "Look again" : "Find the hiring team"}</Button> : undefined}
    >
      <div className="space-y-4">
        <CareerNotice error={find.error ?? save.error} onDismiss={() => { find.reset(); save.reset(); }} />
        {find.data?.stopped && <InlineNotice tone="info" title="Stopped early to keep your account safe">Some lookups were skipped. The people found so far are below.</InlineNotice>}
        {saved && (
          <InlineNotice tone="success" title={`${saved.added} ${saved.added === 1 ? "person" : "people"} added to the list ${saved.name}`} onDismiss={() => setSaved(null)} action={<Button asChild size="sm" variant="outline" className="max-sm:h-11"><Link to={`/lists/${saved.lead_sheet_id}`}>Open the list</Link></Button>}>
            Nothing is sent until you create and start a campaign.{saved.without_profile ? ` ${saved.without_profile} without a LinkedIn link could not be added.` : ""}
          </InlineNotice>
        )}
        {contacts.length === 0 ? (
          <EmptyState icon={UsersIcon} title="No people yet" description={canWrite ? `Find the recruiter, the likely hiring manager and anyone you know at ${company}.` : "Your workspace role can view people but not look for new ones."} className="rounded-lg py-10" />
        ) : (
          <>
            {groups.map((g) => (
              <section key={g.role} aria-label={ROLE_LABEL[g.role]} className="space-y-2">
                <h3 className="text-sm font-semibold">{ROLE_LABEL[g.role]} <span className="font-normal text-muted-foreground">({g.items.length})</span></h3>
                <ul className="space-y-2">{g.items.map((c) => <ContactRow key={c.id} c={c} canWrite={canWrite} selected={picked.has(c.id)} onSelect={(on) => toggle(c.id, on)} />)}</ul>
              </section>
            ))}
            {canWrite && (
              <div className="sticky bottom-2 z-10 flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">{picked.size ? `${picked.size} chosen.` : "Choose people to reach with a campaign."} Notes above are drafts you can copy.</p>
                <div className="flex flex-wrap items-center gap-2">
                  <AiCost className="hidden sm:inline">Drafts use AI credits</AiCost>
                  <Button size="sm" onClick={onSave} disabled={!picked.size || save.isPending} className="gap-1.5 max-sm:h-11"><ListPlusIcon className="size-4" aria-hidden /> {save.isPending ? "Saving..." : "Save as a list for a campaign"}</Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </SectionCard>
  );
}
