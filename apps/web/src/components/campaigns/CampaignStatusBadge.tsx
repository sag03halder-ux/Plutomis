import { StatusPill, type Tone } from "./StatusPill";
import type { CampaignReason } from "@/lib/api/campaign-overview-api";
import { REASON_LABELS } from "@/lib/campaign-list";

const STATUS: Record<string, { tone: Tone; label: string }> = {
  active: { tone: "success", label: "Active" },
  paused: { tone: "warning", label: "Paused" },
  draft: { tone: "neutral", label: "Draft" },
  completed: { tone: "info", label: "Completed" },
};

/** The status the user set. A campaign that cannot send still shows its true status; the reason is a separate chip. */
export function CampaignStatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? STATUS.draft;
  return <StatusPill tone={s.tone}>{s.label}</StatusPill>;
}

const SEVERITY_TONE: Record<CampaignReason["severity"], Tone> = { danger: "danger", warning: "warning", info: "info" };

/** Why a campaign is not sending, in a few words; the full sentence is in the tooltip. */
export function ReasonChip({ reason }: { reason: CampaignReason }) {
  return (
    <StatusPill tone={SEVERITY_TONE[reason.severity]} title={reason.detail}>
      {REASON_LABELS[reason.code]}
    </StatusPill>
  );
}
