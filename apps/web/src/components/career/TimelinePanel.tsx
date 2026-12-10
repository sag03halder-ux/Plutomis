import { useState } from "react";
import { ArrowRightIcon, FileTextIcon, MessageSquareIcon, PlusCircleIcon, UserIcon } from "lucide-react";
import { SectionCard } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { TimelineEvent } from "@/lib/api/career-api";
import { STAGE_LABEL, dateTime, relativeDay } from "./career-format";
import { useAddNote } from "./career-hooks";
import { CareerNotice } from "./CareerStates";

const DOC_LABEL: Record<string, string> = { fit: "Fit read written", tailor: "Resume tailored", cover_letter: "Cover letter written", interview_prep: "Interview prep written" };

/** What one timeline event says, in plain words. */
export function eventText(e: TimelineEvent): string {
  switch (e.kind) {
    case "created": return `Added to the tracker${e.to_stage ? ` as ${STAGE_LABEL[e.to_stage]}` : ""}`;
    case "stage": return `Moved${e.from_stage ? ` from ${STAGE_LABEL[e.from_stage]}` : ""} to ${e.to_stage ? STAGE_LABEL[e.to_stage] : "a new stage"}`;
    case "document": return DOC_LABEL[e.body ?? ""] ?? "Draft written";
    case "contact": return e.body ?? "Contact updated";
    default: return e.body ?? "";
  }
}

const ICON = { created: PlusCircleIcon, stage: ArrowRightIcon, note: MessageSquareIcon, document: FileTextIcon, contact: UserIcon } as const;

/** The card's history, newest first, and a box to add a note (a call, an email, what was said). */
export function TimelinePanel({ appId, events, canWrite }: { appId: string; events: TimelineEvent[]; canWrite: boolean }) {
  const add = useAddNote();
  const [text, setText] = useState("");
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    add.mutate({ id: appId, body: text.trim() }, { onSuccess: () => setText("") });
  };
  return (
    <SectionCard title="Timeline" description="What happened with this job, newest first.">
      {canWrite && (
        <form onSubmit={submit} className="mb-4 space-y-2" aria-label="Add a note">
          <label htmlFor="tl-note" className="sr-only">Note</label>
          <Textarea id="tl-note" value={text} maxLength={4000} rows={2} placeholder="Add a note: a call, an email, what was said" onChange={(e) => setText(e.target.value)} />
          <CareerNotice error={add.error} onDismiss={() => add.reset()} />
          <div className="flex justify-end"><Button type="submit" size="sm" disabled={!text.trim() || add.isPending} className="max-sm:h-11">{add.isPending ? "Adding..." : "Add note"}</Button></div>
        </form>
      )}
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing yet.</p>
      ) : (
        <ol className="space-y-3">
          {events.map((e) => {
            const Icon = ICON[e.kind] ?? MessageSquareIcon;
            return (
              <li key={e.id} className="flex gap-3">
                <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted"><Icon className="size-3.5 text-muted-foreground" aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <p className={e.kind === "note" ? "whitespace-pre-wrap break-words text-sm" : "text-sm"}>{eventText(e)}</p>
                  <p className="text-xs text-muted-foreground" title={dateTime(e.created_at)}>{relativeDay(e.created_at)}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </SectionCard>
  );
}
