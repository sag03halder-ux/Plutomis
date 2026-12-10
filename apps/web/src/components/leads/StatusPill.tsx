import { StatusBadge } from "@/components/ds/StatusBadge";
import { statusLabel } from "@/lib/lead-status";
import { statusTone } from "@/components/leads/lead-tones";

/** The status of a lead as a pill with a dot and a word: the same label and tone on every list (Lead Tracker, Audience, Lead Sheet, lead view). */
export default function StatusPill({ status, className }: { status: string | null | undefined; className?: string }) {
  return (
    <StatusBadge tone={statusTone(status)} className={className}>
      {statusLabel(status)}
    </StatusBadge>
  );
}
