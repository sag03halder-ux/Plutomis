import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { leadsApi } from "@/lib/api/leads-api";

interface IcpInsightsCardProps {
  leadSheetId: string;
  workspaceId: string | null | undefined;
  refreshKey: number;
}

const NEEDED = 30;

/** What the leads that were contacted say about which company sizes and industries accept. Quiet until there is enough to say. */
export default function IcpInsightsCard({ leadSheetId, workspaceId, refreshKey }: IcpInsightsCardProps) {
  const [data, setData] = useState<{ enough: boolean; contacted: number; overall: number | null; insights: Array<{ group: string; verdict: "better" | "worse"; text: string }> } | null>(null);

  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    leadsApi.icpInsights(leadSheetId, workspaceId).then(({ data: d }) => { if (alive && d) setData(d); });
    return () => { alive = false; };
  }, [leadSheetId, workspaceId, refreshKey]);

  if (!data) return null;
  const pct = Math.min(100, Math.round((data.contacted / NEEDED) * 100));
  return (
    <section aria-labelledby="icp-insights-title" className="space-y-3 rounded-xl border bg-card p-4">
      <h4 id="icp-insights-title" className="text-sm font-semibold">What is working</h4>
      {!data.enough ? (
        <div className="space-y-2">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Leads contacted so far" aria-valuemin={0} aria-valuemax={NEEDED} aria-valuenow={Math.min(NEEDED, data.contacted)}>
            <div className="h-full rounded-full bg-primary/60" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-sm text-muted-foreground">Not enough yet: {data.contacted} of {NEEDED} leads have been contacted. Once there are {NEEDED}, this shows which company sizes and industries accept more often.</p>
        </div>
      ) : data.insights.length === 0 ? (
        <p className="text-sm text-muted-foreground">{Math.round((data.overall ?? 0) * 100)}% of contacted leads accepted. No size or industry stands out yet.</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {data.insights.map((i) => (
            <li key={i.text} className="flex items-start gap-2.5">
              <StatusBadge tone={i.verdict === "better" ? "success" : "warning"} className="mt-0.5">{i.verdict === "better" ? "Doing well" : "Weaker"}</StatusBadge>
              <span className="min-w-0">{i.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
