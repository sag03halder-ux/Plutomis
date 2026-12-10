"use client";

/**
 * Find jobs: search LinkedIn jobs with the person's own account (one lookup per search, never while typing), open a job, track it, save the search
 * with an optional daily alert, and read what the alerts found. Career never applies: the person applies on LinkedIn.
 */
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { BellIcon, BookmarkPlusIcon, CompassIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, PageContainer, PageHeader, SegmentedFilter } from "@/components/ds";
import { CareerTabs } from "@/components/career/CareerTabs";
import { CardsSkeleton, CareerError, CareerNotice, ReadOnlyNote } from "@/components/career/CareerStates";
import { useAlertJobs, useCreateApplication, useMarkJob, useSearchJobs } from "@/components/career/career-hooks";
import { JobDetailSheet } from "@/components/career/JobDetailSheet";
import { JobFilterBar } from "@/components/career/JobFilterBar";
import { JobResultCard } from "@/components/career/JobResultCard";
import { SavedSearchesPanel } from "@/components/career/SavedSearchesPanel";
import { SaveSearchDialog } from "@/components/career/SaveSearchDialog";
import { Button } from "@/components/ui/button";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { JobCard, JobFilters, SavedSearch, Stage } from "@/lib/api/career-api";

type Tab = "search" | "alerts" | "saved";
const TABS: Tab[] = ["search", "alerts", "saved"];

export default function CareerJobs() {
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const tab: Tab = TABS.includes(sp.get("tab") as Tab) ? (sp.get("tab") as Tab) : "search";
  const setTab = (t: string) => {
    const p = new URLSearchParams(sp);
    if (t === "search") p.delete("tab");
    else p.set("tab", t);
    setSp(p, { replace: true });
  };

  const [filters, setFilters] = useState<JobFilters>({ keywords: "" });
  const [ran, setRan] = useState<JobFilters | null>(null);
  const [results, setResults] = useState<JobCard[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [open, setOpen] = useState<JobCard | null>(null);
  const [saving, setSaving] = useState(false);
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const search = useSearchJobs();
  const create = useCreateApplication();
  const alerts = useAlertJobs();
  const mark = useMarkJob();

  const runSearch = (f: JobFilters) => {
    setRan(f);
    search.mutate({ filters: f }, { onSuccess: (r) => { setResults(r.items); setCursor(r.next_cursor); } });
  };
  const loadMore = () => {
    if (!ran || !cursor) return;
    search.mutate({ filters: ran, cursor }, { onSuccess: (r) => { setResults((x) => [...x, ...r.items.filter((i) => !x.some((y) => y.linkedin_job_id === i.linkedin_job_id))]); setCursor(r.next_cursor); } });
  };
  const markTracked = (liId: string, appId: string, stage: Stage) => {
    setResults((xs) => xs.map((x) => (x.linkedin_job_id === liId ? { ...x, application_id: appId, application_stage: stage } : x)));
    setOpen((o) => (o && o.linkedin_job_id === liId ? { ...o, application_id: appId, application_stage: stage } : o));
  };
  const track = (job: JobCard) => {
    setTrackingId(job.linkedin_job_id);
    create.mutate(
      { linkedin_job_id: job.linkedin_job_id },
      {
        onSuccess: (out) => {
          markTracked(job.linkedin_job_id, out.application.id, out.application.stage);
          toast.success(out.created ? `${job.title} is in your tracker` : `${job.title} was already in your tracker`);
        },
        onSettled: () => setTrackingId(null),
      },
    );
  };
  const runSaved = (s: SavedSearch) => {
    setFilters(s.filters);
    setTab("search");
    runSearch(s.filters);
  };
  const openAlert = (job: JobCard & { id?: string; alert_new?: boolean }) => {
    setOpen(job);
    if (job.id && job.alert_new && canWrite) mark.mutate({ id: job.id, seen: true });
  };

  const alertCount = alerts.data?.total ?? 0;

  return (
    <PageContainer width="wide">
      <div className="flex min-w-0 flex-col gap-6 pb-8">
        <PageHeader title="Find jobs" documentTitle="Find jobs" description="Search LinkedIn jobs with your own account, track the ones you want, and let a saved search tell you about new ones." tabs={<CareerTabs />} />
        <SegmentedFilter
          label="Find jobs sections"
          value={tab}
          onChange={setTab}
          options={[{ value: "search", label: "Search jobs" }, { value: "alerts", label: "New from alerts", count: alertCount || undefined }, { value: "saved", label: "Saved searches" }]}
        />
        {!canWrite && <ReadOnlyNote />}
        <CareerNotice error={create.error ?? mark.error} onDismiss={() => { create.reset(); mark.reset(); }} />

        {tab === "search" && (
          <div className="space-y-5">
            <JobFilterBar value={filters} onChange={setFilters} onSearch={runSearch} busy={search.isPending} />
            {search.isError && <CareerNotice error={search.error} onDismiss={() => search.reset()} />}
            {!ran ? (
              <EmptyState
                icon={CompassIcon}
                title="Search LinkedIn jobs"
                description={alertCount > 0 ? `Type a job title and press Search. Your alerts found ${alertCount} new ${alertCount === 1 ? "job" : "jobs"} too.` : "Type a job title and press Search. Add places and filters to narrow it down."}
                action={alertCount > 0 ? { label: "See new jobs from alerts", onClick: () => setTab("alerts") } : undefined}
                className="rounded-xl py-12"
              />
            ) : search.isPending && results.length === 0 ? (
              <CardsSkeleton label="Searching LinkedIn" />
            ) : results.length === 0 && !search.isError ? (
              <EmptyState variant="no-results" title="No jobs found" description="Try fewer words, a wider place, or fewer filters." className="rounded-xl py-12" />
            ) : results.length > 0 ? (
              <section aria-label="Search results" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-muted-foreground" role="status">{results.length} {results.length === 1 ? "job" : "jobs"} shown</p>
                  {canWrite && <Button size="sm" variant="outline" onClick={() => setSaving(true)} className="gap-1.5 max-sm:h-11"><BookmarkPlusIcon className="size-4" aria-hidden /> Save this search</Button>}
                </div>
                <ul className="space-y-3">
                  {results.map((j) => <JobResultCard key={j.linkedin_job_id} job={j} onOpen={setOpen} onTrack={track} tracking={trackingId === j.linkedin_job_id} canWrite={canWrite} />)}
                </ul>
                {cursor && (
                  <div className="flex justify-center pt-2">
                    <Button variant="outline" onClick={loadMore} disabled={search.isPending} className="max-sm:h-11 max-sm:w-full">{search.isPending ? "Loading..." : "Load more"}</Button>
                  </div>
                )}
              </section>
            ) : null}
          </div>
        )}

        {tab === "alerts" && (
          alerts.isError ? (
            <CareerError error={alerts.error} what="the new jobs" onRetry={() => alerts.refetch()} />
          ) : alerts.isLoading ? (
            <CardsSkeleton label="Loading new jobs" />
          ) : !alerts.data?.items.length ? (
            <EmptyState icon={BellIcon} title="No new jobs from alerts" description="Save a search and turn on its daily alert. New jobs it finds show up here and in the bell." action={{ label: "Open saved searches", onClick: () => setTab("saved") }} className="rounded-xl py-12" />
          ) : (
            <ul className="space-y-3" aria-label="New jobs from your alerts">
              {alerts.data.items.map((j) => (
                <JobResultCard
                  key={j.id}
                  job={j}
                  isNew={j.alert_new}
                  onOpen={() => openAlert(j)}
                  onTrack={track}
                  tracking={trackingId === j.linkedin_job_id}
                  canWrite={canWrite}
                  extra={canWrite ? (
                    <Button size="sm" variant="ghost" className="gap-1 max-sm:h-11" onClick={() => mark.mutate({ id: j.id, dismissed: true })} aria-label={`Dismiss ${j.title}`}>
                      <XIcon className="size-3.5" aria-hidden /> Dismiss
                    </Button>
                  ) : undefined}
                />
              ))}
            </ul>
          )
        )}

        {tab === "saved" && <SavedSearchesPanel onRun={runSaved} canWrite={canWrite} />}
      </div>
      <JobDetailSheet job={open} onOpenChange={(o) => !o && setOpen(null)} onTrack={track} tracking={!!open && trackingId === open.linkedin_job_id} canWrite={canWrite} />
      {ran && <SaveSearchDialog filters={ran} open={saving} onOpenChange={setSaving} />}
    </PageContainer>
  );
}
