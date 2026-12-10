"use client";

import { useMemo } from "react";
import { Link } from "react-router-dom";
import { DataTable, EmptyState, SectionCard, StatusBadge, type DataTableColumn } from "@/components/ds";
import { campaignRows, campaignStatus, timeAgo, type CampaignRow, type LeadCountsById } from "@/lib/dashboard-model";

const of = (v: { n: number; of: number } | null) =>
  v ? (
    <span className="tabular-nums">
      {v.n.toLocaleString("en-US")} <span className="text-muted-foreground">of {v.of.toLocaleString("en-US")}</span>
    </span>
  ) : (
    <span className="text-muted-foreground" title="Nothing sent yet">-</span>
  );

/** The five campaigns that matter most today: active first, then by recent change. Rates are "x of y", never a bare percent. */
export function CampaignsTable({ campaigns, leadCounts, loading, error, onRetry, onNew }: { campaigns?: any[]; leadCounts?: LeadCountsById; loading: boolean; error: string | null; onRetry: () => void; onNew: () => void }) {
  const rows = useMemo(() => campaignRows(campaigns ?? [], 5, leadCounts), [campaigns, leadCounts]);
  const columns = useMemo<DataTableColumn<CampaignRow>[]>(
    () => [
      { id: "name", header: "Campaign", cell: (r) => <span className="line-clamp-1">{r.name}</span> },
      { id: "status", header: "Status", cell: (r) => { const s = campaignStatus(r.status); return <StatusBadge tone={s.tone}>{s.label}</StatusBadge>; } },
      { id: "accepted", header: "Accepted", cell: (r) => of(r.accepted) },
      { id: "replied", header: "Replied", cell: (r) => of(r.replied) },
      { id: "leads", header: "Leads", numeric: true, cell: (r) => r.leads.toLocaleString("en-US") },
      { id: "last", header: "Last change", cell: (r) => <span className="text-muted-foreground">{timeAgo(r.updatedAt)}</span> },
    ],
    [],
  );
  return (
    <SectionCard
      title="Campaigns"
      flush
      actions={
        <Link to="/campaigns" className="text-sm font-medium text-primary hover:underline">
          All campaigns
        </Link>
      }
    >
      <div className="px-4 pb-4 md:px-5 md:pb-5">
        <DataTable
          caption="Your most active campaigns"
          columns={columns}
          rows={rows}
          getRowId={(r) => r.id}
          loading={loading}
          error={error}
          onRetry={onRetry}
          rowHref={(r) => `/campaigndetails?id=${encodeURIComponent(r.id)}`}
          skeletonRows={4}
          empty={<EmptyState title="No campaigns yet" description="A campaign sends your sequence to a list of people." action={{ label: "New campaign", onClick: onNew }} />}
        />
      </div>
    </SectionCard>
  );
}
