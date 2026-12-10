/**
 * The job on LinkedIn, in two presses: Prepare makes a DRAFT posting on LinkedIn (nothing public) and shows what LinkedIn offers; Publish puts it live
 * for free. Applicants are imported into the pipeline when the person asks. Promoted (paid) posts are not offered.
 */
import { useState } from "react";
import { CheckCircle2, Globe, Inbox, Loader2 } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { formatDay } from "@/components/crm/crm-format";
import { ConfirmDialog, KeyValueList, SectionCard, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Job } from "@/lib/api/recruit-api";
import { EMPLOYMENT_LABEL, WORKPLACE_LABEL } from "@/lib/recruit";
import { usePostingActions } from "./recruit-hooks";

/** What the job still lacks before LinkedIn takes it (the server checks the same list). */
export function postingGaps(job: Job, company: string): string[] {
  const gaps: string[] = [];
  if (!job.linkedin_account_id) gaps.push("a LinkedIn account");
  if (!job.locations.length) gaps.push("a LinkedIn location");
  if (!job.workplace) gaps.push("on site, hybrid or remote");
  if (!job.description || job.description.trim().length < 100) gaps.push("a description of at least 100 characters");
  if (!company.trim()) gaps.push("the company name");
  return gaps;
}

export function PostingPanel({ job, canWrite }: { job: Job; canWrite: boolean }) {
  const { prepare, publish, close, applicants } = usePostingActions(job.id);
  const [company, setCompany] = useState("");
  const [confirm, setConfirm] = useState<"publish" | "close" | null>(null);
  const li = job.linkedin;
  const free = li.publish_options?.free;
  const gaps = postingGaps(job, company);
  const status = li.status;

  return (
    <div className="space-y-6">
      <SectionCard
        title="Post this job on LinkedIn"
        description="People apply on LinkedIn; you import them into this pipeline with their fit already checked."
        actions={status === "published" ? <StatusBadge tone="success">Live</StatusBadge> : status === "draft" ? <StatusBadge tone="info">Draft on LinkedIn</StatusBadge> : status === "closed" ? <StatusBadge tone="neutral">Closed</StatusBadge> : status === "checkpoint" ? <StatusBadge tone="warning">LinkedIn needs a check</StatusBadge> : <StatusBadge tone="neutral">Not posted</StatusBadge>}
      >
        <div className="space-y-4">
          <KeyValueList
            columns={2}
            items={[
              { label: "Title", value: job.title },
              { label: "Location", value: job.locations.map((l) => l.title || l.id).join(", ") || "Not set" },
              { label: "Workplace", value: job.workplace ? WORKPLACE_LABEL[job.workplace] : "Not set" },
              { label: "Type", value: job.employment_type ? EMPLOYMENT_LABEL[job.employment_type] : "Not set" },
            ]}
          />
          {(!status || status === "closed") && canWrite && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!gaps.length) prepare.mutate(company.trim()); }}>
              <div className="max-w-sm">
                <Label htmlFor="post-company" className="mb-1.5 block">Company name, as on LinkedIn</Label>
                <Input id="post-company" value={company} onChange={(e) => setCompany(e.target.value)} maxLength={200} className="max-sm:h-11" />
              </div>
              {gaps.length > 0 && <p className="text-sm text-muted-foreground">Before posting, add {gaps.join(", ")}.</p>}
              <Button type="submit" disabled={gaps.length > 0 || prepare.isPending} className="max-sm:h-11">{prepare.isPending && <Loader2 className="animate-spin" aria-hidden />} Prepare on LinkedIn</Button>
              <p className="text-xs text-muted-foreground">This makes a draft on LinkedIn. Nothing is public until you press Publish.</p>
            </form>
          )}
          {(status === "draft" || status === "checkpoint") && (
            <div className="space-y-3">
              {free?.eligible === false ? (
                <InlineNotice tone="warning" title="LinkedIn does not allow a free posting for this job">{free.ineligible_reason ? `LinkedIn says: ${String(free.ineligible_reason)}. ` : ""}Paid promotion is not offered here. You can still source candidates by search.</InlineNotice>
              ) : (
                <p className="flex items-center gap-2 text-sm"><CheckCircle2 className="size-4 text-success" aria-hidden /> Free posting allowed{free?.estimated_monthly_applicants ? `, about ${free.estimated_monthly_applicants} applicants a month expected` : ""}.</p>
              )}
              {status === "checkpoint" && <InlineNotice tone="warning" title="LinkedIn asked for a check">Open LinkedIn on this account to finish it, then publish again.</InlineNotice>}
              {canWrite && <Button onClick={() => setConfirm("publish")} disabled={free?.eligible === false || publish.isPending} className="max-sm:h-11"><Globe aria-hidden /> Publish for free</Button>}
            </div>
          )}
          {status === "published" && canWrite && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => applicants.mutate()} disabled={applicants.isPending} className="max-sm:h-11">{applicants.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Inbox aria-hidden />} Import applicants</Button>
              <Button variant="outline" onClick={() => setConfirm("close")} disabled={close.isPending} className="max-sm:h-11">Close posting</Button>
            </div>
          )}
          {li.applicants_synced_at && <p className="text-xs text-muted-foreground">Applicants last imported {formatDay(li.applicants_synced_at)}.</p>}
        </div>
      </SectionCard>
      <ConfirmDialog
        open={confirm === "publish"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Publish this job on LinkedIn?"
        description="The job becomes public on LinkedIn under the account of this job. It is free; nothing is paid or promoted."
        confirmLabel="Publish"
        onConfirm={() => publish.mutateAsync().then(() => undefined)}
      />
      <ConfirmDialog
        open={confirm === "close"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Close the LinkedIn posting?"
        description="People can no longer apply. Candidates already in this pipeline stay."
        confirmLabel="Close posting"
        destructive
        onConfirm={() => close.mutateAsync().then(() => undefined)}
      />
    </div>
  );
}
