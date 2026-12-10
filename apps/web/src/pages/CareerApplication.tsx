"use client";

/**
 * One job in the tracker: its stage and facts, the fit check and tailoring, the cover letter, the people to reach and the interview prep. Everything the
 * AI writes is a draft for the person to edit and use. Career never applies or sends: the person applies on the job's page and starts any campaign.
 */
import { safeExternalUrl } from "@/lib/safe-link";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ExternalLinkIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog, EmptyState, PageContainer, PageHeader, SegmentedFilter, StatusBadge } from "@/components/ds";
import { CareerError, CareerNotice, ReadOnlyNote } from "@/components/career/CareerStates";
import { STAGE_LABEL, relativeDay, salaryText, scoreTone } from "@/components/career/career-format";
import { useApplication, useDeleteApplication, usePatchApplication } from "@/components/career/career-hooks";
import { FactsPanel } from "@/components/career/FactsPanel";
import { FitPanel } from "@/components/career/FitPanel";
import { InterviewPanel } from "@/components/career/InterviewPanel";
import { LetterPanel } from "@/components/career/LetterPanel";
import { PeoplePanel } from "@/components/career/PeoplePanel";
import { StageSelect } from "@/components/career/StageSelect";
import { TimelinePanel } from "@/components/career/TimelinePanel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { ApiError } from "@/lib/api/http";
import type { KeywordCheck } from "@/lib/api/career-api";

type Tab = "overview" | "fit" | "letter" | "people" | "interview";
const TABS: Tab[] = ["overview", "fit", "letter", "people", "interview"];

export default function CareerApplication() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const tab: Tab = TABS.includes(sp.get("tab") as Tab) ? (sp.get("tab") as Tab) : "overview";
  const setTab = (t: string) => {
    const p = new URLSearchParams(sp);
    if (t === "overview") p.delete("tab");
    else p.set("tab", t);
    setSp(p, { replace: true });
  };
  const q = useApplication(id);
  const patch = usePatchApplication();
  const del = useDeleteApplication();
  const [confirm, setConfirm] = useState(false);
  const [check, setCheck] = useState<KeywordCheck | null>(null);

  if (q.isError) {
    const missing = q.error instanceof ApiError && q.error.status === 404 && q.error.message !== "Not found";
    return (
      <PageContainer width="wide">
        <div className="space-y-6">
          <PageHeader title="Job" breadcrumb={[{ label: "Tracker", to: "/career/tracker" }, { label: "Job" }]} />
          {missing ? (
            <EmptyState variant="no-results" title="This job is not in your tracker" description="It may have been deleted, or it belongs to someone else." action={{ label: "Open the tracker", href: "/career/tracker" }} className="rounded-xl py-16" />
          ) : (
            <CareerError error={q.error} what="this job" onRetry={() => q.refetch()} />
          )}
        </div>
      </PageContainer>
    );
  }
  if (q.isLoading || !q.data) {
    return (
      <PageContainer width="wide">
        <div className="space-y-6" aria-busy="true" aria-label="Loading the job" role="status">
          <Skeleton className="h-4 w-40" /><Skeleton className="h-8 w-2/3" /><Skeleton className="h-4 w-1/3" /><Skeleton className="h-10 w-full" /><Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </PageContainer>
    );
  }

  const d = q.data;
  const a = d.application;
  const salary = salaryText(a.salary_min, a.salary_max, a.salary_currency);
  const subtitle = [a.company_name, a.location, salary].filter(Boolean).join(" · ");

  return (
    <PageContainer width="wide">
      <div className="flex min-w-0 flex-col gap-6 pb-8">
        <PageHeader
          title={a.title}
          documentTitle={`${a.title} at ${a.company_name}`}
          breadcrumb={[{ label: "Tracker", to: "/career/tracker" }, { label: a.company_name || "Job" }]}
          description={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="break-words">{subtitle || "No company yet"}</span>
              {a.fit_score !== null && <StatusBadge tone={scoreTone(a.fit_score)}>Fit {a.fit_score}</StatusBadge>}
              {a.applied_at && <span className="text-xs">Applied {relativeDay(a.applied_at)}</span>}
            </span>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <StageSelect stage={a.stage} title={a.title} disabled={!canWrite || patch.isPending} onChange={(s) => patch.mutate({ id: a.id, patch: { stage: s } }, { onSuccess: () => toast.success(`Moved to ${STAGE_LABEL[s].toLowerCase()}`) })} />
              {safeExternalUrl(a.url) && (
                <Button asChild variant="outline" size="sm" className="gap-1 max-sm:h-11">
                  <a href={safeExternalUrl(a.url) ?? undefined} target="_blank" rel="noopener noreferrer">Open the job <ExternalLinkIcon className="size-3.5" aria-hidden /></a>
                </Button>
              )}
              {canWrite && <Button variant="ghost" size="icon" onClick={() => setConfirm(true)} aria-label="Delete this job from the tracker" className="size-9 max-sm:size-11"><Trash2Icon className="size-4" aria-hidden /></Button>}
            </div>
          }
        />
        {!canWrite && <ReadOnlyNote />}
        <CareerNotice error={patch.error ?? del.error} onDismiss={() => { patch.reset(); del.reset(); }} />
        <SegmentedFilter
          label="Job sections"
          value={tab}
          onChange={setTab}
          options={[
            { value: "overview", label: "Overview" },
            { value: "fit", label: "Fit" },
            { value: "letter", label: "Letter" },
            { value: "people", label: "People", count: d.contacts.length || undefined },
            { value: "interview", label: "Interview" },
          ]}
        />

        {tab === "overview" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] [&>*]:min-w-0">
            <FactsPanel app={a} description={d.description} canWrite={canWrite} />
            <TimelinePanel appId={a.id} events={d.events} canWrite={canWrite} />
          </div>
        )}
        {tab === "fit" && <FitPanel appId={a.id} canWrite={canWrite} check={check ?? d.documents.keywords?.body ?? null} onCheck={setCheck} fit={d.documents.fit} tailor={d.documents.tailor} />}
        {tab === "letter" && <LetterPanel appId={a.id} canWrite={canWrite} letter={d.documents.cover_letter} />}
        {tab === "people" && <PeoplePanel appId={a.id} company={a.company_name || "the company"} canWrite={canWrite} contacts={d.contacts} />}
        {tab === "interview" && <InterviewPanel appId={a.id} canWrite={canWrite} prep={d.documents.interview_prep} />}

        <p className="text-xs text-muted-foreground">Career never applies or sends for you. <Link to="/career/tracker" className="underline-offset-2 hover:underline">Back to the tracker</Link></p>
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Delete this job from your tracker?"
        description="Its notes, people and drafts are deleted too. Lists you already made from its people stay."
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          await del.mutateAsync(a.id);
          toast.success("Deleted from your tracker");
          navigate("/career/tracker");
        }}
      />
    </PageContainer>
  );
}
