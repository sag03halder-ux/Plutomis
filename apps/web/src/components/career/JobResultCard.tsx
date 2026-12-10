import { safeLinkedInUrl } from "@/lib/safe-link";
import { CheckIcon, ExternalLinkIcon, PlusIcon } from "lucide-react";
import { StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import type { JobCard } from "@/lib/api/career-api";
import { STAGE_LABEL, STAGE_TONE, relativeDay } from "./career-format";

/**
 * One job of a search or an alert: open it (the detail sheet), Track it (into the tracker as Saved) or open it on LinkedIn. A tracked job says where it
 * is instead of offering Track again.
 */
export function JobResultCard({
  job,
  onOpen,
  onTrack,
  tracking,
  canWrite,
  extra,
  isNew,
}: {
  job: JobCard;
  onOpen: (job: JobCard) => void;
  onTrack: (job: JobCard) => void;
  tracking: boolean;
  canWrite: boolean;
  extra?: React.ReactNode;
  isNew?: boolean;
}) {
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20 sm:flex-row sm:items-start" data-testid="job-result">
      <button type="button" onClick={() => onOpen(job)} className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Open ${job.title}${job.company_name ? ` at ${job.company_name}` : ""}`}>
        <span className="flex items-start gap-2">
          <span className="line-clamp-2 break-words font-medium">{job.title}</span>
          {isNew && <StatusBadge tone="info" className="shrink-0">New</StatusBadge>}
        </span>
        <span className="mt-0.5 block truncate text-sm text-muted-foreground">{[job.company_name, job.location].filter(Boolean).join(" · ") || "Company not shown"}</span>
        {job.posted_at && <span className="mt-1 block text-xs text-muted-foreground">Posted {relativeDay(job.posted_at)}</span>}
      </button>
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {job.application_id && job.application_stage ? (
          <StatusBadge tone={STAGE_TONE[job.application_stage]} dot={false} className="gap-1"><CheckIcon className="size-3" aria-hidden /> In your tracker: {STAGE_LABEL[job.application_stage]}</StatusBadge>
        ) : canWrite ? (
          <Button size="sm" onClick={() => onTrack(job)} disabled={tracking} className="gap-1 max-sm:h-11" aria-label={`Track ${job.title}`}>
            <PlusIcon className="size-3.5" aria-hidden /> {tracking ? "Tracking..." : "Track"}
          </Button>
        ) : null}
        {extra}
        <Button asChild size="sm" variant="ghost" className="gap-1 max-sm:h-11">
          <a href={safeLinkedInUrl(job.url) ?? undefined} target="_blank" rel="noopener noreferrer" aria-label={`Open ${job.title} on LinkedIn (new tab)`}>
            LinkedIn <ExternalLinkIcon className="size-3.5" aria-hidden />
          </a>
        </Button>
      </div>
    </li>
  );
}
