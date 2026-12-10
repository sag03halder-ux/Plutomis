"use client";

/**
 * Recruit > Clients (agency mode): every company the agency recruits for, with open jobs, placements, fee terms and who owns the relationship.
 */
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Building2, Plus } from "lucide-react";
import { EmptyState, PageContainer, PageHeader, SegmentedFilter, StatusBadge } from "@/components/ds";
import { timeAgo } from "@/components/crm/crm-format";
import { RowsSkeleton } from "@/components/recruit/RecruitBits";
import { AgencyError } from "@/components/recruit/agency/AgencyBits";
import { ClientFormDialog } from "@/components/recruit/agency/ClientForm";
import { useClients, useMemberNames } from "@/components/recruit/agency/agency-hooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { Client, ClientStatus } from "@/lib/api/recruit-agency-api";
import { CLIENT_STATUS_LABEL, CLIENT_STATUS_TONE, feeTermsText } from "@/lib/recruit-agency";

const FILTERS: Array<{ value: "all" | ClientStatus; label: string }> = [
  { value: "all", label: "All" }, { value: "active", label: "Active" }, { value: "prospect", label: "Prospects" }, { value: "paused", label: "Paused" }, { value: "inactive", label: "Inactive" },
];

function Row({ c }: { c: Client }) {
  const { nameOf } = useMemberNames();
  return (
    <li>
      <Link to={`/recruit/clients/${c.id}`} className="grid gap-2 rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_auto] sm:items-center" data-testid="client-row">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2"><span className="break-words font-semibold">{c.name}</span><StatusBadge tone={CLIENT_STATUS_TONE[c.status]}>{CLIENT_STATUS_LABEL[c.status]}</StatusBadge></p>
          <p className="line-clamp-2 text-sm text-muted-foreground sm:line-clamp-1">{[c.domain, feeTermsText(c.fee), c.guarantee_days ? `${c.guarantee_days} day guarantee` : null].filter(Boolean).join(" · ")}</p>
        </div>
        <dl className="flex gap-5 text-sm">
          <div><dt className="text-xs text-muted-foreground">Open jobs</dt><dd className="font-medium tabular-nums">{c.jobs.open}<span className="text-muted-foreground"> of {c.jobs.total}</span></dd></div>
          <div><dt className="text-xs text-muted-foreground">Placements</dt><dd className="font-medium tabular-nums">{c.placements}</dd></div>
        </dl>
        <p className="text-xs text-muted-foreground sm:text-right">{nameOf(c.owner_id)}{c.last_touched_at ? <><br className="max-sm:hidden" /><span className="sm:hidden"> · </span>touched {timeAgo(c.last_touched_at)}</> : null}</p>
      </Link>
    </li>
  );
}

export default function RecruitClients() {
  const { canWrite } = useWorkspaceRole();
  const navigate = useNavigate();
  const { me } = useMemberNames();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const status = (FILTERS.some((f) => f.value === sp.get("status")) ? sp.get("status") : "all") as "all" | ClientStatus;
  const mine = sp.get("owner") === "me";
  const clients = useClients({ q: q.trim() || undefined, status: status === "all" ? undefined : status, owner_id: mine && me ? me : undefined });
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(sp); if (v) p.set(k, v); else p.delete(k); setSp(p, { replace: true }); };
  const filtered = !!q.trim() || status !== "all" || mine;

  return (
    <PageContainer>
      <PageHeader
        title="Clients"
        documentTitle="Clients"
        description="The companies you recruit for: their jobs, fee terms, guarantee and who looks after them."
        actions={canWrite ? <Button onClick={() => setOpen(true)} className="max-sm:h-11"><Plus aria-hidden /> New client</Button> : null}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or website" aria-label="Search clients" className="h-9 w-full sm:w-64 max-sm:h-11" />
        <SegmentedFilter label="Client status" value={status} onChange={(v) => setParam("status", v === "all" ? null : v)} options={FILTERS} />
        <SegmentedFilter label="Owner" value={mine ? "me" : "all"} onChange={(v) => setParam("owner", v === "me" ? "me" : null)} options={[{ value: "all", label: "Everyone's" }, { value: "me", label: "Mine" }]} />
      </div>
      <div className="mt-4">
        {clients.isError ? (
          <AgencyError error={clients.error} what="your clients" onRetry={() => clients.refetch()} />
        ) : clients.isLoading ? (
          <RowsSkeleton label="Loading your clients" />
        ) : !clients.data?.length ? (
          filtered ? (
            <EmptyState variant="no-results" title="No clients match" description="Clear the search or the filters." className="rounded-xl border border-dashed py-12" />
          ) : (
            <EmptyState
              icon={Building2}
              title="Add your first client"
              description="Put in the company, its fee terms and guarantee. Then give each job its client, and placements work out the fee for you."
              action={canWrite ? { label: "New client", onClick: () => setOpen(true) } : undefined}
              className="rounded-xl border border-dashed py-14"
            />
          )
        ) : (
          <ul className="grid gap-3" aria-label="Clients">{clients.data.map((c) => <Row key={c.id} c={c} />)}</ul>
        )}
      </div>
      <ClientFormDialog open={open} onOpenChange={setOpen} onSaved={(c) => navigate(`/recruit/clients/${c.id}`)} />
    </PageContainer>
  );
}
