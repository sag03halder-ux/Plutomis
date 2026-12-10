"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircleIcon, ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, Loader2Icon, MicIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CountChip } from "@/components/ds";
import { useMeetingNote } from "@/hooks/useMeetingNotes";
import { noteErrorText, type NoteListItem } from "@/lib/api/meeting-notes-api";
import { ActionItems } from "./ActionItems";
import { BriefLine } from "./Brief";
import { NoteStatus, SuggestedOutcomeChip } from "./notes-ui";
import { OutcomeCard } from "./OutcomeCard";
import { ShowTranscriptButton, TranscriptWindow } from "./Transcript";

const H = ({ children }: { children: React.ReactNode }) => <h5 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</h5>;

/**
 * One note inside a meeting card: the summary, the key takeaways, the commitments and the outcome suggestion, with the next actions as a count and a link to the
 * brief. The transcript is never printed here: "Show transcript" opens it in its own window, and the timestamps under the takeaways open it at that line.
 */
export function InlineNote({ note, canWrite, defaultOpen = false }: { note: NoteListItem; canWrite: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [tx, setTx] = useState<{ open: boolean; at: number | null }>({ open: false, at: null });
  const detail = useMeetingNote(open && note.state === "ready" ? note.id : undefined);
  const d = detail.data;
  const brief = d?.summary?.brief ?? null;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  const openTranscript = (at: number | null = null) => setTx({ open: true, at });
  const proposed = note.actions?.proposed ?? 0;
  return (
    <div className="rounded-lg border bg-card" data-testid="inline-note">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2.5">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-w-0 flex-1 basis-48 items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Chevron aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <MicIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-sm font-medium">{note.title}</span>
        </button>
        <NoteStatus note={note} />
        {note.state === "ready" && <SuggestedOutcomeChip outcome={note.suggested_outcome && note.suggested_outcome !== "unknown" ? note.suggested_outcome : null} />}
        <Button asChild variant="ghost" size="sm" className="h-7 px-2"><Link to={`/meeting-notes/${note.id}`}><ExternalLinkIcon /> Open the brief</Link></Button>
      </div>
      {!open && note.state === "ready" && note.excerpt && <p className="line-clamp-2 px-3 pb-2.5 pl-[2.6rem] text-sm text-muted-foreground">{note.excerpt}</p>}
      {!open && note.state === "failed" && <p className="px-3 pb-2.5 pl-[2.6rem] text-xs text-destructive">{noteErrorText(note.error?.code, note.error?.message)}</p>}
      {open && (
        <div className="space-y-4 border-t px-3 py-3 pl-4">
          {note.state === "processing" && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2Icon className="size-4 animate-spin" aria-hidden /> Still being processed. This updates by itself.</p>}
          {note.state === "failed" && <p className="flex items-start gap-2 text-sm text-destructive"><AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden /> {noteErrorText(note.error?.code, note.error?.message)}</p>}
          {note.state === "ready" && detail.isPending && <Skeleton className="h-24 w-full" />}
          {note.state === "ready" && detail.isError && <p className="text-sm text-muted-foreground">The note could not be loaded. <button className="underline" onClick={() => void detail.refetch()}>Try again</button></p>}
          {d && (
            <>
              {d.summary ? (
                <>
                  <div><H>Summary</H><p className="whitespace-pre-wrap text-sm leading-6">{d.summary.summary}</p></div>
                  {brief ? (
                    <>
                      {brief.takeaways.length > 0 && <div><H>Key takeaways</H><ul className="space-y-1.5">{brief.takeaways.slice(0, 4).map((t) => <BriefLine key={t.text} item={t} onEvidence={openTranscript} />)}</ul></div>}
                      {(brief.commitments.ours.length > 0 || brief.commitments.theirs.length > 0) && (
                        <div><H>Commitments</H><ul className="space-y-1.5">{[...brief.commitments.ours.map((c) => ({ ...c, text: `You: ${c.text}` })), ...brief.commitments.theirs.map((c) => ({ ...c, text: `Them: ${c.text}` }))].slice(0, 5).map((c) => <BriefLine key={c.text} item={c} onEvidence={openTranscript} />)}</ul></div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/30 px-3 py-2 text-sm" data-testid="inline-actions">
                        <span className="font-medium">Next actions</span>
                        {note.actions?.state === "pending" ? <span className="flex items-center gap-1.5 text-muted-foreground"><Loader2Icon className="size-3.5 animate-spin" aria-hidden /> Preparing</span> : <CountChip>{proposed}</CountChip>}
                        <span className="text-muted-foreground">{note.actions?.state === "pending" ? "" : proposed === 0 ? "Nothing waiting" : "waiting for you"}</span>
                        {proposed > 0 && <Button asChild size="sm" variant="outline" className="ml-auto h-7"><Link to={`/meeting-notes/${note.id}#next-actions`}>Review them</Link></Button>}
                      </div>
                    </>
                  ) : (
                    <div><H>Action items</H><ActionItems note={d.note} items={d.summary.action_items} canWrite={canWrite} /></div>
                  )}
                  <div className="rounded-lg border bg-muted/20 p-3"><H>Outcome</H><OutcomeCard note={d.note} suggested={d.summary.suggested_outcome} reason={d.summary.outcome_reason} canWrite={canWrite} /></div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{d.note.summary_state === "pending" ? "The summary is being written." : d.note.summary_state === "failed" ? "The summary could not be written. The transcript is still there." : "There is no summary for this note."}</p>
              )}
              {d.transcript.length > 0 && <ShowTranscriptButton onClick={() => openTranscript()} lines={d.transcript.length} />}
            </>
          )}
        </div>
      )}
      <TranscriptWindow noteId={note.id} open={tx.open} onOpenChange={(open) => setTx((t) => ({ ...t, open }))} atMs={tx.at} />
    </div>
  );
}
