"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AiCreatedBadge, useAiCreated } from "@/components/copilot/AiCreatedBadge";
import { GuideLink } from "@/components/guides";
import { BulkBar, DataTable, DensityToggle, EmptyState, FilterBar, PageContainer, PageHeader, SegmentedFilter, type DataTableColumn } from "@/components/ds";
import { useDensity } from "@/lib/density";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { accountsApi } from "@/lib/api/accounts-api";
import { leadsApi } from "@/lib/api/leads-api";
import { campaignOverviewApi, campaignOverviewKeys, type CampaignOverviewRow } from "@/lib/api/campaign-overview-api";
import { CreateCampaignModal } from "@/components/campaigns/CreateCampaignModal";
import { CampaignStatusBadge, ReasonChip } from "@/components/campaigns/CampaignStatusBadge";
import { StageBar } from "@/components/campaigns/StageBar";
import { counterOrDerived, leadDerivedCounts } from "@/lib/campaign-progress";
import {
  STATUS_TABS,
  SORTS,
  bulkTargets,
  campaignStatus,
  countByStatus,
  filterCampaigns,
  isDirectional,
  ofPhrase,
  percent,
  relativeTime,
  sortCampaigns,
  sourceLabel,
  type BulkAction,
  type ListCampaign,
  type SortKey,
  type StatusTab,
} from "@/lib/campaign-list";
import { toast } from "sonner";
import { Plus, Pause, Play, Trash2, AlertCircle, Loader2, MoreHorizontal, Megaphone, ExternalLink, Sparkles } from "lucide-react";
import type { Campaign } from "@plutomis/shared-types";

const detailsUrl = (id: string) => `/campaigndetails?id=${id}`;

/** "18 of 24" with the percentage under it; a percentage from fewer than 20 is marked as a hint. */
function Rate({ part, whole, label }: { part: number; whole: number; label: string }) {
  if (whole <= 0) return <span className="text-muted-foreground" aria-label={`${label}: none yet`}>-</span>;
  const pct = percent(part, whole);
  return (
    <div className="whitespace-nowrap tabular-nums" aria-label={`${label}: ${ofPhrase(part, whole)}`}>
      <div className="text-sm">{ofPhrase(part, whole)}</div>
      <div className="text-xs text-muted-foreground">
        {pct}
        {isDirectional(whole) && <span title="Fewer than 20, so the percentage is only a hint"> directional</span>}
      </div>
    </div>
  );
}

function TodayCell({ ov, status }: { ov: CampaignOverviewRow | undefined; status: string }) {
  if (!ov || status !== "active") return <span className="text-muted-foreground">-</span>;
  const { invites, messages } = ov.sent_today;
  const cap = ov.invite_capacity_today;
  return (
    <div className="whitespace-nowrap tabular-nums" aria-label={`Sent today: ${invites} invites${cap ? ` of ${cap} possible` : ""}, ${messages} messages`}>
      <div className="text-sm">
        {invites}
        {cap !== null && <span className="text-muted-foreground"> / {cap}</span>}
      </div>
      <div className="text-xs text-muted-foreground">{messages > 0 ? `${messages} ${messages === 1 ? "message" : "messages"}` : "invites"}</div>
    </div>
  );
}

function RowMenu({ campaign, status, busy, onToggle, onDelete }: { campaign: Campaign; status: string; busy: boolean; onToggle: () => void; onDelete: () => void }) {
  const canToggle = status === "active" || status === "paused";
  return (
    <div className="flex items-center justify-end gap-1">
      {canToggle && (
        // icon only until the table has room for the word (at 1440 the word pushed the column out of the table and clipped it)
        <Button variant="outline" size="sm" className="hidden h-8 gap-1.5 max-2xl:w-8 max-2xl:px-0 lg:inline-flex" onClick={onToggle} disabled={busy} aria-label={`${status === "active" ? "Pause" : "Resume"} ${campaign.name || "campaign"}`}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : status === "active" ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          <span className="hidden 2xl:inline">{status === "active" ? "Pause" : "Resume"}</span>
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${campaign.name || "campaign"}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem asChild>
            <Link to={detailsUrl(campaign.id)}>
              <ExternalLink className="size-4" /> Open
            </Link>
          </DropdownMenuItem>
          {canToggle && (
            <DropdownMenuItem onSelect={onToggle} disabled={busy}>
              {status === "active" ? <Pause className="size-4" /> : <Play className="size-4" />}
              {status === "active" ? "Pause" : "Resume"}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onDelete} className="text-destructive focus:text-destructive">
            <Trash2 className="size-4" /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export default function CampaignsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const [params, setParams] = useSearchParams();

  // ── Data state ──────────────────────────────────────────────────────────
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [leadSheets, setLeadSheets] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ── UI state (the filters live in the URL so a view can be shared and survives a refresh) ──
  const tabParam = params.get("status");
  const status: StatusTab = STATUS_TABS.some((t) => t.value === tabParam) ? (tabParam as StatusTab) : "all";
  const search = params.get("q") ?? "";
  const account = params.get("account") ?? "";
  const aiOnly = params.get("ai") === "1";
  const aiCreated = useAiCreated("campaign");
  const sortParam = params.get("sort");
  const sort: SortKey = SORTS.some((s) => s.value === sortParam) ? (sortParam as SortKey) : "recent";
  const setParam = (key: string, value: string, fallback = "") => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === fallback) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  };

  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<Campaign[] | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // ── Refs: track mounted state and current workspaceId ──────────────────
  const isMountedRef = useRef(true);
  const workspaceIdRef = useRef<string | null>(workspaceId ?? null);
  if (workspaceId) {
    workspaceIdRef.current = workspaceId;
  }
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Progress, today's sends and reason chips: a second request, so the list itself never waits for it.
  const overview = useQuery({
    queryKey: campaignOverviewKeys.all(workspaceId),
    queryFn: ({ signal }) => campaignOverviewApi.list(signal),
    enabled: !!workspaceId,
    staleTime: 30_000,
  });
  const overviewById = useMemo(() => new Map((overview.data ?? []).map((r) => [r.id, r])), [overview.data]);
  // people in a campaign, counted from the leads like the list does (the counter on the row can lag behind)
  const leadsOf = (c: { id: string; total_leads?: number | null }) => overviewById.get(c.id)?.lead_counts.total ?? c.total_leads ?? 0;

  // ── Load all data ──────────────────────────────────────────────────────
  const loadData = useCallback(async () => {
    const wid = workspaceIdRef.current;
    if (!wid) return;

    setIsLoading(true);
    setError(null);

    const [campaignsRes, accountsRes, leadSheetsRes] = await Promise.allSettled([
      campaignsApi.list(wid),
      accountsApi.listLinkedInAccounts({ workspace_id: wid }),
      leadsApi.listLeadSheets(wid),
    ]);

    if (!isMountedRef.current) return;

    if (campaignsRes.status === "fulfilled") {
      const { data, error: err } = campaignsRes.value;
      if (err) {
        setError(err.message);
        setCampaigns([]);
      } else {
        setCampaigns(Array.isArray(data) ? data : []);
      }
    } else {
      setError("Failed to load campaigns");
      setCampaigns([]);
    }

    if (accountsRes.status === "fulfilled") {
      const { data } = accountsRes.value;
      if (Array.isArray(data)) {
        setAccounts(data.filter((a: any) => a.status === "active" && a.workspace_id === wid));
      }
    }

    if (leadSheetsRes.status === "fulfilled") {
      const { data } = leadSheetsRes.value;
      if (Array.isArray(data)) {
        setLeadSheets(data);
      }
    }

    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (workspaceId) {
      loadData();
    }
  }, [workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshAll = () => {
    loadData();
    qc.invalidateQueries({ queryKey: campaignOverviewKeys.all(workspaceIdRef.current) });
  };

  // ── Handlers ───────────────────────────────────────────────────────────
  // After creating, open the new campaign (its setup checklist is the next step) instead of leaving the user to find it.
  const handleCreateSuccess = (campaignId?: string) => {
    setShowCreateDialog(false);
    if (campaignId) navigate(detailsUrl(campaignId));
    else refreshAll();
  };

  const setStatusOf = async (campaign: Campaign, nextStatus: "active" | "paused"): Promise<boolean> => {
    const wid = workspaceIdRef.current;
    if (!wid) return false;
    const { error: err } = await campaignsApi.update(campaign.id, { workspace_id: wid, status: nextStatus } as any);
    if (err) {
      toast.error(`Could not ${nextStatus === "active" ? "resume" : "pause"} ${campaign.name || "campaign"}`, { description: err.message });
      return false;
    }
    return true;
  };

  const handleToggleCampaign = async (campaign: Campaign) => {
    const nextStatus = campaign.status === "active" ? "paused" : "active";
    setBusyIds((s) => new Set(s).add(campaign.id));
    if (await setStatusOf(campaign, nextStatus)) {
      toast.success(nextStatus === "active" ? "Campaign resumed" : "Campaign paused");
      refreshAll();
    }
    setBusyIds((s) => {
      const n = new Set(s);
      n.delete(campaign.id);
      return n;
    });
  };

  const runBulk = async (action: BulkAction) => {
    const chosen = campaigns.filter((c) => selected.has(c.id));
    const { apply, skipped } = bulkTargets(chosen, action);
    if (apply.length === 0) {
      toast.info(action === "pause" ? "None of the selected campaigns is active" : "None of the selected campaigns is paused");
      return;
    }
    setBulkBusy(true);
    const toastId = toast.loading(`${action === "pause" ? "Pausing" : "Resuming"} 0 of ${apply.length}`);
    let ok = 0;
    for (const c of apply) {
      if (await setStatusOf(c, action === "pause" ? "paused" : "active")) ok += 1;
      toast.loading(`${action === "pause" ? "Pausing" : "Resuming"} ${ok} of ${apply.length}`, { id: toastId });
    }
    const failed = apply.length - ok;
    const verb = action === "pause" ? "Paused" : "Resumed";
    toast.success(`${verb} ${ok} ${ok === 1 ? "campaign" : "campaigns"}`, {
      id: toastId,
      description: [skipped > 0 ? `${skipped} skipped (not ${action === "pause" ? "active" : "paused"})` : "", failed > 0 ? `${failed} failed` : ""].filter(Boolean).join(", ") || undefined,
    });
    setBulkBusy(false);
    setSelected(new Set());
    refreshAll();
  };

  const openDelete = (list: Campaign[]) => {
    setDeleteConfirmText("");
    setDeleteTargets(list);
  };

  const confirmDelete = async () => {
    const wid = workspaceIdRef.current;
    if (!deleteTargets || !wid) return;
    setIsDeleting(true);
    const deleted: string[] = [];
    for (const c of deleteTargets) {
      const { error: err } = await campaignsApi.deleteCascade(c.id, wid);
      if (err) toast.error(`Failed to delete ${c.name || "campaign"}`, { description: err.message });
      else deleted.push(c.id);
    }
    if (deleted.length > 0) {
      toast.success(deleted.length === 1 ? "Campaign deleted" : `${deleted.length} campaigns deleted`);
      setCampaigns((prev) => prev.filter((c) => !deleted.includes(c.id)));
      setSelected((s) => new Set([...s].filter((id) => !deleted.includes(id))));
      qc.invalidateQueries({ queryKey: campaignOverviewKeys.all(wid) });
    }
    setDeleteTargets(null);
    setIsDeleting(false);
  };

  // ── Derived lists ────────────────────────────────────────────────────────
  const counts = useMemo(() => countByStatus(campaigns as ListCampaign[]), [campaigns]);
  const senderOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of overview.data ?? []) for (const s of r.senders) seen.set(s.id, s.name);
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [overview.data]);
  const visible = useMemo(
    () => sortCampaigns(filterCampaigns(campaigns as ListCampaign[], { status, q: search, account }).filter((c) => !aiOnly || aiCreated.byId.has(c.id)), sort, overviewById) as Campaign[],
    [campaigns, status, search, account, sort, overviewById, aiOnly, aiCreated.byId],
  );
  const sendingCount = counts.active;
  const filtersOn = status !== "all" || !!search || !!account || aiOnly;
  const clearFilters = () => setParams(new URLSearchParams(), { replace: true });

  const reasonsOf = (id: string) => overviewById.get(id)?.reasons ?? [];
  const [density] = useDensity();

  const columns: DataTableColumn<Campaign>[] = [
    {
      id: "name",
      header: "Campaign",
      label: "Campaign",
      primary: true,
      cell: (c) => {
        const sender = overviewById.get(c.id)?.senders.map((s) => s.name).join(", ");
        return (
          <span className="block min-w-0">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">{c.name || "Unnamed campaign"}</span>
              <AiCreatedBadge type="campaign" id={c.id} compact />
            </span>
            <span className="block truncate text-xs font-normal text-muted-foreground">
              {sourceLabel(c.source_type ?? c.lead_sheet_type)}
              {sender ? ` · ${sender}` : ""}
            </span>
          </span>
        );
      },
    },
    {
      id: "status",
      header: "Status",
      cell: (c) => (
        <div className="flex flex-wrap items-center gap-1">
          <CampaignStatusBadge status={campaignStatus(c)} />
          {reasonsOf(c.id).map((r) => (
            <ReasonChip key={r.code} reason={r} />
          ))}
        </div>
      ),
    },
    {
      id: "progress",
      header: "Progress",
      width: "min-w-[9rem]",
      cell: (c) => {
        const ov = overviewById.get(c.id);
        if (ov) return <StageBar total={ov.lead_counts.total} byStatus={ov.lead_counts.by_status} />;
        return overview.isError ? <span className="text-muted-foreground">-</span> : <Skeleton className="h-8 w-28" />;
      },
    },
    { id: "today", header: "Today", numeric: true, cell: (c) => <TodayCell ov={overviewById.get(c.id)} status={campaignStatus(c)} /> },
    // a counter that was never kept (seeded or imported data) reads zero: use the count from the leads, the overview's source
    { id: "accepted", header: "Accepted", cell: (c) => { const d = leadDerivedCounts(overviewById.get(c.id)?.lead_counts.by_status); const sent = counterOrDerived(c.sent_count, d.invitesSent); return <Rate part={Math.min(counterOrDerived(c.accepted_count, d.accepted), sent)} whole={sent} label="Accepted of invites sent" />; } },
    { id: "replied", header: "Replied", cell: (c) => { const d = leadDerivedCounts(overviewById.get(c.id)?.lead_counts.by_status); const msgs = counterOrDerived(c.messages_sent_count, d.messagesSent); return <Rate part={Math.min(counterOrDerived(c.replies_received_count, d.replies), msgs)} whole={msgs} label="Replied of messages sent" />; } },
    { id: "last", header: "Last send", cell: (c) => <span className="whitespace-nowrap text-muted-foreground">{overviewById.get(c.id) ? relativeTime(overviewById.get(c.id)!.last_send_at) : "-"}</span> },
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      label: "Actions",
      align: "right",
      width: "w-24 2xl:w-32",
      cell: (c) => <RowMenu campaign={c} status={campaignStatus(c)} busy={busyIds.has(c.id)} onToggle={() => handleToggleCampaign(c)} onDelete={() => openDelete([c])} />,
    },
  ];

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <PageContainer width="wide" className="gap-4">
      <PageHeader
        title="Campaigns"
        description={isLoading ? "Loading campaigns" : `${campaigns.length} ${campaigns.length === 1 ? "campaign" : "campaigns"}, ${sendingCount} active`}
        actions={
          <>
            <GuideLink slug="launch-first-campaign" />
            <Button onClick={() => setShowCreateDialog(true)} data-tour="campaigns-new">
              <Plus className="size-4" />
              <span className="hidden sm:inline">New campaign</span>
              <span className="sm:hidden">New</span>
            </Button>
          </>
        }
      />

      <SegmentedFilter
        label="Campaign status"
        value={status}
        onChange={(v) => setParam("status", v, "all")}
        options={STATUS_TABS.map((t) => ({ value: t.value, label: t.label, count: counts[t.value] }))}
        className="self-start"
      />

      {selected.size > 0 ? (
        <BulkBar count={selected.size} onClear={() => setSelected(new Set())}>
          <Button size="sm" variant="ghost" className="gap-1.5" disabled={bulkBusy} onClick={() => runBulk("pause")}>
            <Pause className="size-3.5" /> Pause
          </Button>
          <Button size="sm" variant="ghost" className="gap-1.5" disabled={bulkBusy} onClick={() => runBulk("resume")}>
            <Play className="size-3.5" /> Resume
          </Button>
          <Button size="sm" variant="ghost" className="gap-1.5 text-destructive hover:text-destructive" disabled={bulkBusy} onClick={() => openDelete(campaigns.filter((c) => selected.has(c.id)))}>
            <Trash2 className="size-3.5" /> Delete
          </Button>
        </BulkBar>
      ) : (
        <FilterBar
          search={search}
          onSearchChange={(v) => setParam("q", v)}
          searchPlaceholder="Search campaigns by name"
          searchLabel="Search campaigns"
          filters={senderOptions.length > 1 ? [{ key: "account", label: "Sender", options: senderOptions.map((s) => ({ value: s.id, label: s.name })) }] : []}
          values={{ account: account || undefined }}
          onChange={(v) => setParam("account", (Array.isArray(v.account) ? v.account[0] : v.account) ?? "")}
          trailing={
            <>
              {(aiCreated.byId.size > 0 || aiOnly) && (
                <Button type="button" size="sm" variant={aiOnly ? "secondary" : "outline"} aria-pressed={aiOnly} onClick={() => setParam("ai", aiOnly ? "" : "1")} data-testid="ai-created-filter">
                  <Sparkles className="size-3.5" /> AI-created
                  <span className="ml-1 rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{aiCreated.byId.size}</span>
                </Button>
              )}
              <Select value={sort} onValueChange={(v) => setParam("sort", v, "recent")}>
                <SelectTrigger className="w-[170px]" aria-label="Sort by">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORTS.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.value === "recent" ? s.label : `Sort: ${s.label}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <DensityToggle />
            </>
          }
        />
      )}

      {!error && overview.isError && !isLoading && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>Progress, today's sends and the reasons a campaign is not sending could not be loaded. The campaigns below are unaffected.</span>
            <Button size="sm" variant="outline" onClick={() => overview.refetch()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div data-tour="campaigns-table" className="min-w-0">
      <DataTable
        caption="Campaigns"
        columns={columns}
        rows={visible}
        getRowId={(c) => c.id}
        density={density}
        loading={isLoading}
        error={error}
        onRetry={refreshAll}
        rowHref={(c) => detailsUrl(c.id)}
        selection={{ selected, onChange: setSelected, rowLabel: (c) => c.name || "campaign" }}
        empty={
          filtersOn ? (
            <EmptyState variant="no-results" title="No campaigns match" description="Nothing matches these filters." action={{ label: "Clear filters", onClick: clearFilters }} />
          ) : (
            <EmptyState
              icon={Megaphone}
              title="No campaigns yet"
              description="A campaign sends connection requests and follow-ups from one LinkedIn account to a list of leads."
              action={{ label: "New campaign", onClick: () => setShowCreateDialog(true) }}
              secondary={{ label: "Import leads first", href: "/leads" }}
            />
          )
        }
        footer={
          visible.length > 0
            ? "Accepted is of invites sent and replied is of messages sent. A percentage from fewer than 20 is marked directional. Today counts invites against the sender's daily limit (UTC day)."
            : undefined
        }
      />
      </div>

      {/* Create Campaign Modal — only rendered when open */}
      {showCreateDialog && (
        <CreateCampaignModal isOpen={showCreateDialog} onClose={() => setShowCreateDialog(false)} onSuccess={handleCreateSuccess} accounts={accounts} leadSheets={leadSheets} />
      )}

      {/* Delete confirmation: one campaign as before, several need the word "delete" typed */}
      {deleteTargets && (
        <Dialog open onOpenChange={(open) => { if (!open && !isDeleting) setDeleteTargets(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{deleteTargets.length === 1 ? "Delete campaign" : `Delete ${deleteTargets.length} campaigns`}</DialogTitle>
              <DialogDescription>
                {deleteTargets.length === 1
                  ? `Are you sure you want to delete "${deleteTargets[0].name}"? This will permanently delete the campaign and all ${leadsOf(deleteTargets[0]).toLocaleString()} associated leads. This action cannot be undone.`
                  : `This will permanently delete ${deleteTargets.length} campaigns and all ${deleteTargets.reduce((n, c) => n + leadsOf(c), 0).toLocaleString()} associated leads. This action cannot be undone.`}
              </DialogDescription>
            </DialogHeader>
            {deleteTargets.length > 1 && (
              <div className="space-y-2">
                <label htmlFor="delete-confirm" className="text-sm font-medium">
                  Type <span className="font-mono">delete</span> to confirm
                </label>
                <Input id="delete-confirm" value={deleteConfirmText} onChange={(e) => setDeleteConfirmText(e.target.value)} autoComplete="off" />
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleteTargets(null)} disabled={isDeleting}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={confirmDelete} disabled={isDeleting || (deleteTargets.length > 1 && deleteConfirmText.trim().toLowerCase() !== "delete")}>
                {isDeleting ? (
                  <>
                    <Loader2 className="mr-2 size-4 animate-spin" /> Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="mr-2 size-4" /> Delete
                  </>
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </PageContainer>
  );
}
