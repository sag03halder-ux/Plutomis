import { BAR } from "./CampaignProgressCard";
import { buildCampaignProgress } from "@/lib/campaign-progress";
import { cn } from "@/lib/utils";

/**
 * Where a campaign's leads are right now as one thin bar (the same partition as the campaign page: every lead in exactly one stage).
 * The words are in the accessible name and the tooltip, not only in the colours. Never shows an empty campaign as progress.
 */
export function StageBar({ total, byStatus, className }: { total: number; byStatus: Record<string, number>; className?: string }) {
  const progress = buildCampaignProgress(total, byStatus);
  const segments = progress.rows.filter((r) => r.count > 0);
  if (progress.total === 0) {
    return <span className="text-xs text-muted-foreground">No leads yet</span>;
  }
  const summary = segments.map((r) => `${r.label} ${r.count.toLocaleString()}`).join(", ");
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex h-2 w-full gap-px overflow-hidden rounded-full bg-muted" role="img" aria-label={`${progress.total.toLocaleString()} leads: ${summary}`} title={summary}>
        {segments.map((r) => (
          <span key={r.key} className={`${BAR[r.tone]} h-full`} style={{ flexGrow: r.count, flexBasis: 0, minWidth: 3 }} />
        ))}
      </div>
      <p className="mt-1 text-xs tabular-nums text-muted-foreground">
        {progress.started.toLocaleString()} of {progress.total.toLocaleString()} started
      </p>
    </div>
  );
}
