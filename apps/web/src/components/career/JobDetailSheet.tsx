import { safeLinkedInUrl } from "@/lib/safe-link";
import { Link } from "react-router-dom";
import { ExternalLinkIcon, PlusIcon } from "lucide-react";
import { KeyValueList, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import type { JobCard } from "@/lib/api/career-api";
import { STAGE_LABEL, STAGE_TONE, day, noDashes, relativeDay } from "./career-format";
import { useJob } from "./career-hooks";
import { CareerNotice } from "./CareerStates";

/**
 * One job in full: the posting's description (line breaks kept), applicants, posted date, company facts. The description is read from LinkedIn the first
 * time (one lookup) and kept. Track puts it in the tracker; applying happens on LinkedIn.
 */
export function JobDetailSheet({ job, onOpenChange, onTrack, tracking, canWrite }: { job: JobCard | null; onOpenChange: (o: boolean) => void; onTrack: (job: JobCard) => void; tracking: boolean; canWrite: boolean }) {
  const q = useJob(job?.linkedin_job_id ?? null);
  const d = q.data;
  const tracked = d?.application_id ? { id: d.application_id, stage: d.application_stage! } : job?.application_id ? { id: job.application_id, stage: job.application_stage! } : null;
  return (
    <Sheet open={!!job} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        {job && (
          <>
            <SheetHeader className="space-y-1 border-b p-4 pr-12 text-left sm:p-6 sm:pr-12">
              <SheetTitle className="break-words text-lg leading-snug">{job.title}</SheetTitle>
              <SheetDescription className="break-words">{[job.company_name, job.location].filter(Boolean).join(" · ")}</SheetDescription>
              <div className="flex flex-wrap items-center gap-2 pt-2">
                {tracked ? (
                  <Button asChild size="sm" variant="outline" className="max-sm:h-11"><Link to={`/career/applications/${tracked.id}`}>Open in tracker</Link></Button>
                ) : canWrite ? (
                  <Button size="sm" onClick={() => onTrack(job)} disabled={tracking} className="gap-1 max-sm:h-11"><PlusIcon className="size-3.5" aria-hidden /> {tracking ? "Tracking..." : "Track this job"}</Button>
                ) : null}
                {tracked && <StatusBadge tone={STAGE_TONE[tracked.stage]}>{STAGE_LABEL[tracked.stage]}</StatusBadge>}
                <Button asChild size="sm" variant="ghost" className="gap-1 max-sm:h-11">
                  <a href={safeLinkedInUrl(job.url) ?? undefined} target="_blank" rel="noopener noreferrer">Apply on LinkedIn <ExternalLinkIcon className="size-3.5" aria-hidden /></a>
                </Button>
              </div>
            </SheetHeader>
            <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
              {q.isError ? (
                <CareerNotice error={q.error} />
              ) : q.isLoading || !d ? (
                <div className="space-y-2" aria-busy="true" aria-label="Loading the job" role="status">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-3 w-full" />)}</div>
              ) : (
                <>
                  <KeyValueList
                    columns={2}
                    items={[
                      { label: "Posted", value: d.posted_at ? `${day(d.posted_at)} (${relativeDay(d.posted_at)})` : "Not shown" },
                      { label: "Applicants", value: d.applicants === null ? "Not shown" : d.applicants.toLocaleString() },
                      ...(d.company_industry ? [{ label: "Industry", value: d.company_industry }] : []),
                      ...(d.company_size ? [{ label: "Company size", value: `${d.company_size.toLocaleString()} people` }] : []),
                    ]}
                  />
                  <section aria-label="Job description" className="space-y-2">
                    <h3 className="text-sm font-semibold">Description</h3>
                    {d.description ? (
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">{noDashes(d.description)}</p>
                    ) : (
                      <p className="text-sm text-muted-foreground">LinkedIn did not share a description for this job. Open it on LinkedIn to read it.</p>
                    )}
                  </section>
                  <p className="text-xs text-muted-foreground">Career never applies for you. Apply on LinkedIn, then mark the card Applied in your tracker.</p>
                </>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
