import { Link } from "react-router-dom";
import { AlertCircleIcon, Loader2Icon, MicIcon } from "lucide-react";
import type { PersonRow } from "@/lib/api/crm-api";
import { cn } from "@/lib/utils";

type Note = NonNullable<PersonRow["meeting_notes"]>;

const COPY: Record<Note["state"], { label: (n: number) => string; icon: typeof MicIcon; tone: string }> = {
  ready: { label: (n) => `${n} meeting ${n === 1 ? "note" : "notes"}, with a summary`, icon: MicIcon, tone: "bg-success-bg text-success-fg" },
  processing: { label: (n) => `${n} meeting ${n === 1 ? "note" : "notes"}, still processing`, icon: Loader2Icon, tone: "bg-info-bg text-info-fg" },
  failed: { label: (n) => `${n} meeting ${n === 1 ? "note" : "notes"}, could not be processed`, icon: AlertCircleIcon, tone: "bg-danger-bg text-danger-fg" },
};

/** The small icon in an Outreach row: has a summary, processing, failed, or nothing. It opens the latest note without opening the lead. */
export function NotesIndicator({ note }: { note: PersonRow["meeting_notes"] | null }) {
  if (!note) return <span className="text-muted-foreground" aria-label="No meeting notes">-</span>;
  const c = COPY[note.state];
  const Icon = c.icon;
  const pending = note.actions_pending ?? 0;
  const label = `${c.label(note.count)}${pending > 0 ? `, ${pending} next ${pending === 1 ? "action" : "actions"} waiting` : ""}`;
  return (
    <Link
      to={`/meeting-notes/${note.latest_id}`}
      onClick={(e) => e.stopPropagation()}
      title={label}
      aria-label={`${label}. Open the latest.`}
      data-testid="notes-indicator"
      data-state={note.state}
      className={cn("inline-flex h-6 min-w-6 items-center justify-center gap-1 rounded-full px-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", c.tone)}
    >
      <Icon aria-hidden className={cn("size-3.5", note.state === "processing" && "motion-safe:animate-spin")} />
      {note.count > 1 && <span className="tabular-nums">{note.count}</span>}
      {(note.actions_pending ?? 0) > 0 && <span aria-hidden data-testid="actions-dot" className="size-1.5 rounded-full bg-primary" />}
    </Link>
  );
}
