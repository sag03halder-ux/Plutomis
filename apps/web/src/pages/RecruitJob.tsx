"use client";

/**
 * Recruit > a job. Tabs: Pipeline (board or table, bulk moves and tags), Sourcing (LinkedIn search with the fit worked out), LinkedIn (post the job and
 * import applicants), Outreach (sequences on the job's list) and Details (the job form). A candidate opens in a side panel (?candidate=<id>).
 */
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MoreHorizontal, Search, Trash2, Users } from "lucide-react";
import { BulkBar, ConfirmDialog, EmptyState, PageContainer, PageHeader, SegmentedFilter, StatusBadge, RouteTabs } from "@/components/ds";
import { CandidateBoard, CandidateTable } from "@/components/recruit/CandidateBoard";
import { CandidateDrawer } from "@/components/recruit/CandidateDrawer";
import { JobForm } from "@/components/recruit/JobForm";
import { OutreachPanel } from "@/components/recruit/OutreachPanel";
import { PostingPanel } from "@/components/recruit/PostingPanel";
import { RecruitError, RowsSkeleton } from "@/components/recruit/RecruitBits";
import { RejectDialog } from "@/components/recruit/RejectDialog";
import { SourcingPanel } from "@/components/recruit/SourcingPanel";
import { useBulkCandidates, useCandidates, useDeleteJob, usePatchCandidate, useRecruitJob, useUpdateJob } from "@/components/recruit/recruit-hooks";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { FitTier, Job, JobStatus, Stage } from "@/lib/api/recruit-api";
import { JOB_STATUS_LABEL, JOB_STATUS_TONE, STAGE_LABEL, boardStages, placeText, salaryText, yearsText } from "@/lib/recruit";
import { useRecruitAgency } from "@/hooks/useRecruitAgency";
import { ShortlistsPanel } from "@/components/recruit/agency/ShortlistsPanel";
import { PlacementDialog } from "@/components/recruit/agency/PlacementDialog";

type Tab = "pipeline" | "source" | "linkedin" | "outreach" | "details" | "shortlists";
const TABS: Array<[Tab, string]> = [["pipeline", "Pipeline"], ["source", "Sourcing"], ["linkedin", "LinkedIn posting"], ["outreach", "Outreach"], ["details", "Details"]];
/** Agency mode adds the client shortlists, right after the pipeline. */
const AGENCY_TABS: Array<[Tab, string]> = [TABS[0], ["shortlists", "Shortlists"], ...TABS.slice(1)];

function Pipeline({ job, canWrite, onOpen, agency }: { job: Job; canWrite: boolean; onOpen: (id: string) => void; agency: boolean }) {
  const stages = boardStages(agency);
  const [view, setView] = useState<"board" | "table">("board");
  const [q, setQ] = useState("");
  const [tier, setTier] = useState<"all" | FitTier>("all");
  const [stage, setStage] = useState<"all" | Stage>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejectFor, setRejectFor] = useState<{ ids: string[]; who: string; client?: boolean } | null>(null);
  const [placeFor, setPlaceFor] = useState<{ id: string; name: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [tag, setTag] = useState("");
  const list = useCandidates(job.id, { q: q.trim() || undefined, tier: tier === "all" ? undefined : tier, stage: view === "table" && stage !== "all" ? stage : undefined });
  const patch = usePatchCandidate(job.id);
  const bulk = useBulkCandidates(job.id);
  const items = list.data?.items ?? [];

  const move = (c: { id: string; name: string }, to: Stage) => {
    if (to === "rejected" || to === "client_rejected") { setRejectFor({ ids: [c.id], who: c.name, client: to === "client_rejected" }); return; }
    if (to === "placed") { setPlaceFor({ id: c.id, name: c.name }); return; }
    patch.mutate({ id: c.id, body: { stage: to }, success: `${c.name}: ${STAGE_LABEL[to].toLowerCase()}` });
  };

  if (list.isError) return <RecruitError error={list.error} what="the pipeline" onRetry={() => list.refetch()} />;
  if (list.isLoading) return <div className="flex gap-4 overflow-hidden" aria-busy="true" aria-label="Loading the pipeline">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72 w-64 shrink-0 rounded-xl" />)}</div>;
  if (!job.total) {
    return (
      <EmptyState
        icon={Users}
        title="No candidates yet"
        description="Search LinkedIn from the Sourcing tab, or post the job and import applicants. Everyone you add shows up here with their fit."
        action={{ label: "Find candidates", href: `/recruit/jobs/${job.id}?tab=source` }}
        className="rounded-xl border border-dashed py-14"
      />
    );
  }
  return (
    <div className={selected.size ? "space-y-4 pb-20" : "space-y-4"}>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedFilter label="Pipeline view" value={view} onChange={(v) => { setView(v as "board" | "table"); setSelected(new Set()); }} options={[{ value: "board", label: "Board" }, { value: "table", label: "Table" }]} />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, tag" aria-label="Search candidates" className="h-9 w-full sm:w-64 max-sm:h-11" />
        <SegmentedFilter label="Fit" value={tier} onChange={(v) => setTier(v as "all" | FitTier)} options={[{ value: "all", label: "Any fit" }, { value: "strong", label: "Strong" }, { value: "good", label: "Good" }, { value: "weak", label: "Weak" }]} />
        {view === "table" && <SegmentedFilter label="Stage" value={stage} onChange={(v) => setStage(v as "all" | Stage)} options={[{ value: "all", label: "All stages" }, ...stages.map((s) => ({ value: s, label: `${STAGE_LABEL[s]} ${list.data?.counts[s] ?? 0}` }))]} />}
      </div>
      {!canWrite && <p className="text-sm text-muted-foreground" role="status">You can view the pipeline. Ask an owner or member to move candidates.</p>}
      {items.length === 0 ? (
        <EmptyState variant="no-results" title="Nobody matches" description="Clear the search or the fit filter." className="rounded-xl border border-dashed py-12" />
      ) : view === "board" ? (
        <CandidateBoard items={items} canWrite={canWrite} onOpen={(c) => onOpen(c.id)} onMove={move} stages={stages} />
      ) : (
        <>
          <BulkBar count={selected.size} noun="selected" onClear={() => setSelected(new Set())} className="fixed inset-x-4 bottom-4 z-30 shadow-lg sm:inset-x-auto sm:right-8">
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" className="max-sm:h-11">Move to</Button></DropdownMenuTrigger>
              <DropdownMenuContent>
                {stages.filter((s) => s !== "placed").map((s) => (
                  <DropdownMenuItem key={s} onSelect={() => (s === "rejected" || s === "client_rejected" ? setRejectFor({ ids: [...selected], who: `${selected.size} candidates`, client: s === "client_rejected" }) : bulk.mutate({ ids: [...selected], stage: s }, { onSuccess: () => setSelected(new Set()) }))}>{STAGE_LABEL[s]}</DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Popover open={tagOpen} onOpenChange={(o) => { setTagOpen(o); if (!o) setTag(""); }}>
              <PopoverTrigger asChild><Button size="sm" variant="ghost" className="max-sm:h-11">Add tag</Button></PopoverTrigger>
              <PopoverContent align="start" className="w-64">
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (tag.trim()) bulk.mutate({ ids: [...selected], add_tags: [tag.trim()] }, { onSuccess: () => { setTagOpen(false); setTag(""); } }); }}>
                  <Input value={tag} onChange={(e) => setTag(e.target.value)} maxLength={24} placeholder="Tag" aria-label="Tag to add" autoFocus className="h-9" />
                  <Button type="submit" size="sm" disabled={!tag.trim() || bulk.isPending}>Add</Button>
                </form>
              </PopoverContent>
            </Popover>
            <Button size="sm" variant="ghost" className="text-danger-fg max-sm:h-11" onClick={() => setConfirmRemove(true)}>Remove from job</Button>
          </BulkBar>
          <CandidateTable items={items} selected={selected} onSelect={setSelected} onOpen={(c) => onOpen(c.id)} canWrite={canWrite} />
        </>
      )}
      <RejectDialog
        open={!!rejectFor}
        who={rejectFor?.who ?? ""}
        busy={patch.isPending || bulk.isPending}
        client={!!rejectFor?.client}
        onCancel={() => setRejectFor(null)}
        onConfirm={(reason) => {
          const r = rejectFor!;
          const stage: Stage = r.client ? "client_rejected" : "rejected";
          setRejectFor(null);
          if (r.ids.length === 1 && !selected.size) patch.mutate({ id: r.ids[0], body: { stage, rejection_reason: reason }, success: `${r.who}: ${STAGE_LABEL[stage].toLowerCase()}` });
          else bulk.mutate({ ids: r.ids, stage, rejection_reason: reason }, { onSuccess: () => setSelected(new Set()) });
        }}
      />
      {agency && <PlacementDialog open={!!placeFor} onOpenChange={(o) => { if (!o) setPlaceFor(null); }} candidate={placeFor} job={job} />}
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Remove ${selected.size} from this job?`}
        description="Their stage history and notes for this job are deleted. They stay as leads in the job's list, so any outreach history is kept."
        confirmLabel="Remove"
        destructive
        onConfirm={() => bulk.mutateAsync({ ids: [...selected], remove: true }).then(() => setSelected(new Set()))}
      />
    </div>
  );
}

export default function RecruitJob() {
  const { id } = useParams<{ id: string }>();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const { canWrite } = useWorkspaceRole();
  const { agency } = useRecruitAgency();
  const job = useRecruitJob(id);
  const update = useUpdateJob(id ?? "");
  const del = useDeleteJob();
  const patch = usePatchCandidate(id ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rejectFrom, setRejectFrom] = useState<{ id: string; name: string; client?: boolean } | null>(null);
  const [placeFrom, setPlaceFrom] = useState<{ id: string; name: string } | null>(null);
  const tabList = agency ? AGENCY_TABS : TABS;
  const tab = (tabList.some(([t]) => t === sp.get("tab")) ? sp.get("tab") : "pipeline") as Tab;
  const candidateId = sp.get("candidate");
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(sp); if (v) p.set(k, v); else p.delete(k); setSp(p, { replace: true }); };
  const tabs = useMemo(() => tabList.map(([t, label]) => ({ label, to: `/recruit/jobs/${id}${t === "pipeline" ? "" : `?tab=${t}`}`, active: t === tab })), [id, tab, tabList]);

  if (job.isError) return <PageContainer><RecruitError error={job.error} what="this job" onRetry={() => job.refetch()} /><Link to="/recruit" className="text-sm underline underline-offset-2">Back to jobs</Link></PageContainer>;
  if (job.isLoading || !job.data) return <PageContainer><Skeleton className="h-8 w-1/3" /><RowsSkeleton label="Loading the job" count={3} /></PageContainer>;
  const j = job.data;
  const facts = [agency && j.client ? `For ${j.client.name}` : null, placeText(j.location_text, j.workplace), yearsText(j.min_years, j.max_years), salaryText(j.salary), j.hiring_manager?.name ? `Hiring manager: ${j.hiring_manager.name}` : null].filter(Boolean).join(" · ");
  const setStatus = (s: JobStatus) => update.mutate({ body: { status: s }, success: `Job is now ${JOB_STATUS_LABEL[s].toLowerCase()}` });

  return (
    <PageContainer width={tab === "pipeline" ? "full" : "wide"}>
      <div className="mx-auto flex w-full min-w-0 max-w-[1280px] flex-col gap-6">
        <PageHeader
          title={j.title}
          documentTitle={j.title}
          breadcrumb={agency && j.client ? [{ label: "Clients", to: "/recruit/clients" }, { label: j.client.name, to: `/recruit/clients/${j.client.id}` }, { label: j.title }] : [{ label: "Jobs", to: "/recruit" }, { label: j.title }]}
          status={<StatusBadge tone={JOB_STATUS_TONE[j.status]}>{JOB_STATUS_LABEL[j.status]}</StatusBadge>}
          description={facts || "Add a location, years and pay in Details."}
          actions={
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" className="max-sm:h-11"><Link to={`/recruit/jobs/${j.id}?tab=source`}><Search aria-hidden /> Find candidates</Link></Button>
              {canWrite && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More job actions" className="max-sm:size-11"><MoreHorizontal aria-hidden /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {(["open", "paused", "closed", "draft"] as JobStatus[]).filter((s) => s !== j.status).map((s) => <DropdownMenuItem key={s} onSelect={() => setStatus(s)}>Mark as {JOB_STATUS_LABEL[s].toLowerCase()}</DropdownMenuItem>)}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-danger-fg" onSelect={() => setConfirmDelete(true)}><Trash2 aria-hidden /> Delete job</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          }
          tabs={<RouteTabs label="Job" tabs={tabs} />}
        />
        <div className="min-w-0 pb-8">
          {tab === "pipeline" && <Pipeline job={j} canWrite={canWrite} onOpen={(cid) => setParam("candidate", cid)} agency={agency} />}
          {tab === "shortlists" && agency && <ShortlistsPanel job={j} canWrite={canWrite} />}
          {tab === "source" && <SourcingPanel key={j.id} job={j} canWrite={canWrite} />}
          {tab === "linkedin" && <PostingPanel job={j} canWrite={canWrite} />}
          {tab === "outreach" && <OutreachPanel job={j} canWrite={canWrite} />}
          {tab === "details" && <div className="max-w-3xl"><JobForm key={j.updated_at ?? j.id} job={j} canWrite={canWrite} saving={update.isPending} submitLabel="Save" onSubmit={(body) => update.mutate({ body })} agency={agency} /></div>}
        </div>
      </div>
      <CandidateDrawer
        id={candidateId}
        job={j}
        canWrite={canWrite}
        onClose={() => setParam("candidate", null)}
        agency={agency}
        onMove={(c, s) => (s === "rejected" || s === "client_rejected" ? setRejectFrom({ ...c, client: s === "client_rejected" }) : s === "placed" && agency ? setPlaceFrom(c) : patch.mutate({ id: c.id, body: { stage: s }, success: `${c.name}: ${STAGE_LABEL[s].toLowerCase()}` }))}
      />
      <RejectDialog open={!!rejectFrom} who={rejectFrom?.name ?? ""} client={!!rejectFrom?.client} onCancel={() => setRejectFrom(null)} onConfirm={(reason) => { const c = rejectFrom!; const stage: Stage = c.client ? "client_rejected" : "rejected"; setRejectFrom(null); patch.mutate({ id: c.id, body: { stage, rejection_reason: reason }, success: `${c.name}: ${STAGE_LABEL[stage].toLowerCase()}` }); }} />
      {agency && <PlacementDialog open={!!placeFrom} onOpenChange={(o) => { if (!o) setPlaceFrom(null); }} candidate={placeFrom} job={j} />}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${j.title}?`}
        description="The pipeline, its history and notes are deleted. The job's list and its leads stay in Lists, with any campaign history."
        confirmLabel="Delete job"
        destructive
        onConfirm={() => del.mutateAsync(j.id).then(() => navigate("/recruit"))}
      />
    </PageContainer>
  );
}
