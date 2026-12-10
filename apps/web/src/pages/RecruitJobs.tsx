"use client";

/**
 * Recruit > Jobs: every open role with where its candidates are. A job is the start of everything in Recruit: its requirements drive the candidate search
 * and the fit check, its list carries the sequences, and its posting brings in applicants.
 */
import { Link, useSearchParams } from "react-router-dom";
import { Building2, BriefcaseBusiness, Globe, MapPin, Plus, Search, Sparkles, Users } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { EmptyState, PageContainer, PageHeader, SegmentedFilter, StatusBadge } from "@/components/ds";
import { RecruitError, RowsSkeleton } from "@/components/recruit/RecruitBits";
import { useRecruitJobs } from "@/components/recruit/recruit-hooks";
import { Button } from "@/components/ui/button";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useRecruitAgency } from "@/hooks/useRecruitAgency";
import { AgencySettingsButton } from "@/components/recruit/agency/AgencyBits";
import { useClients } from "@/components/recruit/agency/agency-hooks";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { recruitApi } from "@/lib/api/recruit-api";
import type { Job, JobStatus, Stage } from "@/lib/api/recruit-api";
import { JOB_STATUS_LABEL, JOB_STATUS_TONE, STAGE_LABEL, placeText } from "@/lib/recruit";

const FILTERS: Array<{ value: "all" | JobStatus; label: string }> = [
  { value: "all", label: "All" }, { value: "open", label: "Open" }, { value: "draft", label: "Draft" }, { value: "paused", label: "Paused" }, { value: "closed", label: "Closed" },
];
const IN_HOUSE_FUNNEL: Stage[] = ["sourced", "contacted", "replied", "screening", "interview", "offer", "hired"];
const AGENCY_FUNNEL: Stage[] = ["sourced", "contacted", "replied", "screening", "submitted", "client_interview", "offer", "placed"];

function Funnel({ job, agency }: { job: Job; agency: boolean }) {
  const FUNNEL = agency ? AGENCY_FUNNEL : IN_HOUSE_FUNNEL;
  const n = (s: Stage) => job.counts[s] ?? 0;
  const active = FUNNEL.reduce((acc, s) => acc + n(s), 0);
  if (!job.total) return <p className="text-sm text-muted-foreground">No candidates yet</p>;
  return (
    <div className="space-y-2">
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
        {FUNNEL.map((s, i) => n(s) > 0 && <span key={s} className="h-full bg-primary" style={{ width: `${(n(s) / Math.max(active, 1)) * 100}%`, opacity: 0.3 + (i / FUNNEL.length) * 0.7 }} />)}
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {FUNNEL.filter((s) => n(s) > 0).map((s) => (
          <div key={s} className="flex gap-1"><dt className="text-muted-foreground">{STAGE_LABEL[s]}</dt><dd className="font-medium tabular-nums">{n(s)}</dd></div>
        ))}
        {n("rejected") > 0 && <div className="flex gap-1"><dt className="text-muted-foreground">Rejected</dt><dd className="font-medium tabular-nums">{n("rejected")}</dd></div>}
        {agency && n("client_rejected") > 0 && <div className="flex gap-1"><dt className="text-muted-foreground">Client rejected</dt><dd className="font-medium tabular-nums">{n("client_rejected")}</dd></div>}
      </dl>
    </div>
  );
}

function JobCard({ job, agency }: { job: Job; agency: boolean }) {
  const where = placeText(job.location_text, job.workplace);
  return (
    <li>
      <Link to={`/recruit/jobs/${job.id}`} className="block rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="job-card">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="break-words text-base font-semibold">{job.title}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              {agency && job.client && <span className="inline-flex items-center gap-1 font-medium text-foreground"><Building2 className="size-3.5" aria-hidden />{job.client.name}</span>}
              {where && <span className="inline-flex items-center gap-1"><MapPin className="size-3.5" aria-hidden />{where}</span>}
              <span className="inline-flex items-center gap-1"><Users className="size-3.5" aria-hidden />{job.total === 1 ? "1 candidate" : `${job.total} candidates`}</span>
              {job.hiring_manager?.name && <span>Hiring manager: {job.hiring_manager.name}</span>}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-1.5">
            {job.linkedin.status === "published" && <StatusBadge tone="success" dot={false}><Globe className="size-3" aria-hidden /> Live on LinkedIn</StatusBadge>}
            <StatusBadge tone={JOB_STATUS_TONE[job.status]}>{JOB_STATUS_LABEL[job.status]}</StatusBadge>
          </div>
        </div>
        <div className="mt-3"><Funnel job={job} agency={agency} /></div>
      </Link>
    </li>
  );
}

export default function RecruitJobs() {
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const status = (FILTERS.some((f) => f.value === sp.get("status")) ? sp.get("status") : "all") as "all" | JobStatus;
  const { agency } = useRecruitAgency();
  const { workspaceId } = useWorkspace();
  const clientId = agency ? sp.get("client") : null;
  const all = useRecruitJobs(status === "all" ? undefined : status);
  // agency mode: the jobs of one client (the server filters; in-house there is no client filter)
  const byClient = useQuery({ queryKey: ["recruit", workspaceId, "jobs", status, "client", clientId], queryFn: ({ signal }) => recruitApi.jobs(status === "all" ? undefined : status, signal, clientId!), enabled: !!workspaceId && !!clientId, retry: false });
  const jobs = clientId ? byClient : all;
  const clients = useClients({}, agency);
  const newJob = (
    <div className="flex flex-wrap gap-2">
      <AgencySettingsButton />
      {canWrite && <Button asChild className="max-sm:h-11"><Link to={clientId ? `/recruit/jobs/new?client=${clientId}` : "/recruit/jobs/new"}><Plus aria-hidden /> New job</Link></Button>}
    </div>
  );

  return (
    <PageContainer>
      <PageHeader title="Jobs" documentTitle="Jobs" description="Your open roles and where every candidate is. Find people, check the fit, reach out, and book interviews from one place." actions={newJob} />
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedFilter label="Job status" value={status} onChange={(v) => { const p = new URLSearchParams(sp); if (v === "all") p.delete("status"); else p.set("status", v); setSp(p, { replace: true }); }} options={FILTERS} />
        {agency && (
          <Select value={clientId ?? "all"} onValueChange={(v) => { const p = new URLSearchParams(sp); if (v === "all") p.delete("client"); else p.set("client", v); setSp(p, { replace: true }); }}>
            <SelectTrigger className="h-9 w-56 max-sm:h-11" aria-label="Client"><SelectValue placeholder="All clients" /></SelectTrigger>
            <SelectContent><SelectItem value="all">All clients</SelectItem>{(clients.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>
      <div className="mt-4">
        {jobs.isError ? (
          <RecruitError error={jobs.error} what="your jobs" onRetry={() => jobs.refetch()} />
        ) : jobs.isLoading ? (
          <RowsSkeleton label="Loading your jobs" />
        ) : !jobs.data?.length ? (
          status === "all" && !clientId ? (
            <EmptyState
              icon={BriefcaseBusiness}
              title="Open your first job"
              description={
                <span className="mx-auto block max-w-md space-y-2">
                  <span className="block">Describe the role and its must-haves. Recruit then:</span>
                  <span className="flex items-start gap-2 text-left"><Search className="mt-0.5 size-4 shrink-0" aria-hidden /> searches LinkedIn with your account (classic, Sales Navigator or Recruiter)</span>
                  <span className="flex items-start gap-2 text-left"><Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden /> checks every candidate against the must-haves and says why</span>
                  <span className="flex items-start gap-2 text-left"><Users className="mt-0.5 size-4 shrink-0" aria-hidden /> keeps a pipeline from sourced to hired, with your sequences and interview links</span>
                </span>
              }
              action={canWrite ? { label: "New job", href: "/recruit/jobs/new" } : undefined}
              className="rounded-xl border border-dashed py-14"
            />
          ) : (
            <EmptyState variant="no-results" title={status === "all" ? "No jobs for this client" : `No ${JOB_STATUS_LABEL[status as JobStatus].toLowerCase()} jobs`} description={clientId ? "Try another client or status, or open a job for this client." : "Try another status."} className="rounded-xl border border-dashed py-12" />
          )
        ) : (
          <ul className="grid gap-3" aria-label="Jobs">{jobs.data.map((j) => <JobCard key={j.id} job={j} agency={agency} />)}</ul>
        )}
      </div>
    </PageContainer>
  );
}
