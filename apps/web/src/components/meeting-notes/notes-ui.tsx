import { CheckCircle2Icon, CircleHelpIcon, UserXIcon } from "lucide-react";
import { StatusBadge, Tag } from "@/components/ds";
import type { Tone } from "@/components/ds";
import { STEP_LABEL, type NoteListItem, type SuggestedOutcome } from "@/lib/api/meeting-notes-api";
import { cn } from "@/lib/utils";

export const formatMinutes = (ms: number) => {
  const m = Math.round(ms / 60000);
  if (m < 1) return ms > 0 ? "under a minute" : "";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
};

/** Ready, Processing (with the step and how far), Failed. Always a word, never colour alone. */
export function NoteStatus({ note, className }: { note: Pick<NoteListItem, "state" | "step" | "progress" | "summary_state" | "error">; className?: string }) {
  if (note.state === "failed") return <StatusBadge tone="danger" className={className}>Failed</StatusBadge>;
  if (note.state === "processing" || note.state === "recording") {
    const step = note.step ? STEP_LABEL[note.step] ?? note.step : "Processing";
    const progress = note.step === "transcribing" && note.progress.total > 1 ? ` ${note.progress.done} of ${note.progress.total}` : "";
    return <StatusBadge tone="info" pulse className={className}>{note.state === "recording" ? "Recording" : `${step}${progress}`}</StatusBadge>;
  }
  if (note.summary_state === "pending") return <StatusBadge tone="info" pulse className={className}>Writing the summary</StatusBadge>;
  if (note.summary_state === "failed") return <StatusBadge tone="warning" className={className}>No summary</StatusBadge>;
  if (note.error?.code === "no_speech") return <StatusBadge tone="neutral" className={className}>No speech</StatusBadge>;
  return <StatusBadge tone="success" className={className}>Ready</StatusBadge>;
}

const OUTCOME_COPY: Record<SuggestedOutcome, { label: string; tone: Tone; icon: typeof CheckCircle2Icon }> = {
  held: { label: "Looks like it was held", tone: "success", icon: CheckCircle2Icon },
  no_show: { label: "Looks like a no show", tone: "warning", icon: UserXIcon },
  unknown: { label: "Outcome unclear", tone: "neutral", icon: CircleHelpIcon },
};

/** The model's suggestion. It is only a suggestion: applying it is a separate, explicit action. */
export function SuggestedOutcomeChip({ outcome, className }: { outcome: SuggestedOutcome | null; className?: string }) {
  if (!outcome) return null;
  const c = OUTCOME_COPY[outcome];
  return <StatusBadge tone={c.tone} dot={false} className={cn("gap-1", className)}><c.icon aria-hidden className="size-3" /> {c.label}</StatusBadge>;
}

export const sourceTag = (n: Pick<NoteListItem, "source" | "platform">) => (
  <Tag>{n.source === "upload" ? "Upload" : n.platform === "meet" ? "Google Meet" : n.platform === "zoom" ? "Zoom" : "Recorded"}</Tag>
);
