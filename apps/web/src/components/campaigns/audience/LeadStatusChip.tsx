import { StatusBadge } from "@/components/ds/StatusBadge";
import { statusLabel } from "@/lib/lead-status";
import { leadStatusTone } from "./lead-status-tone";

/** A lead's status as a tone chip with its word. The same label and tone wherever the audience is listed. */
export function LeadStatusChip({ status, label }: { status: string | null | undefined; label?: string }) {
  return <StatusBadge tone={leadStatusTone(status)}>{label ?? statusLabel(status)}</StatusBadge>;
}
