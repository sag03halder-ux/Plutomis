"use client";

/**
 * Tracker: every job the person is going after, as a board (a column per stage) or a list. On a phone the board becomes one stage at a time.
 * Cards move with their Move menu. Career never applies for anyone: the person applies on the company's or LinkedIn's page and moves the card.
 */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BriefcaseIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, PageContainer, PageHeader, SegmentedFilter, StatusBadge } from "@/components/ds";
import { AddJobDialog } from "@/components/career/AddJobDialog";
import { ApplicationCard } from "@/components/career/ApplicationCard";
import { CareerTabs } from "@/components/career/CareerTabs";
import { CareerError, CareerNotice, ReadOnlyNote } from "@/components/career/CareerStates";
import { STAGE_LABEL, STAGE_TONE, relativeDay, scoreTone } from "@/components/career/career-format";
import { useApplications, usePatchApplication } from "@/components/career/career-hooks";
import { TrackerBoard } from "@/components/career/TrackerBoard";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { STAGES, type Application, type Stage } from "@/lib/api/career-api";

type View = "board" | "list";

export default function CareerTracker() {
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const view: View = sp.get("view") === "list" ? "list" : "board";
  const [phoneStage, setPhoneStage] = useState<Stage>("saved");
  const [adding, setAdding] = useState(false);
  const apps = useApplications();
  const patch = usePatchApplication();

  const items = apps.data?.items ?? [];
  const sorted = useMemo(() => [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at)), [items]);
  const setView = (v: string) => {
    const p = new URLSearchParams(sp);
    if (v === "list") p.set("view", "list");
    else p.delete("view");
    setSp(p, { replace: true });
  };
  const onMove = (a: Application, stage: Stage) =>
    patch.mutate({ id: a.id, patch: { stage } }, { onSuccess: () => toast.success(`${a.title}: ${STAGE_LABEL[stage].toLowerCase()}`) });

  return (
    <PageContainer width="full">
      <div className="mx-auto flex w-full min-w-0 max-w-[1840px] flex-col gap-6 pb-8">
        <PageHeader
          title="Tracker"
          documentTitle="Career tracker"
          description="Every job you are going after. Move a card when something happens. You apply on the job's own page, then mark it Applied here."
          actions={canWrite ? <Button onClick={() => setAdding(true)} className="gap-1.5 max-sm:h-11"><PlusIcon className="size-4" aria-hidden /> Add a job</Button> : undefined}
          tabs={<CareerTabs />}
        />
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedFilter label="Tracker view" value={view} onChange={setView} options={[{ value: "board", label: "Board" }, { value: "list", label: "List" }]} />
          {apps.data && <p className="text-sm text-muted-foreground">{apps.data.total} {apps.data.total === 1 ? "job" : "jobs"}</p>}
        </div>
        {!canWrite && <ReadOnlyNote />}
        <CareerNotice error={patch.error} onDismiss={() => patch.reset()} />

        {apps.isError ? (
          <CareerError error={apps.error} what="your tracker" onRetry={() => apps.refetch()} />
        ) : apps.isLoading ? (
          <div className="flex gap-3 overflow-hidden" aria-busy="true" aria-label="Loading your tracker" role="status">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-72 w-64 shrink-0 rounded-xl" />)}</div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={BriefcaseIcon}
            title="Nothing tracked yet"
            description="Find a job and press Track, or add one you found elsewhere. Each card keeps the job, your notes, the people to reach and your drafts."
            action={{ label: "Find jobs", href: "/career/jobs" }}
            secondary={canWrite ? { label: "Add a job by hand", onClick: () => setAdding(true) } : undefined}
            className="rounded-xl py-16"
          />
        ) : view === "board" ? (
          <>
            <div className="hidden md:block"><TrackerBoard items={items} canWrite={canWrite} onMove={onMove} /></div>
            <div className="space-y-3 md:hidden">
              <label className="sr-only" htmlFor="phone-stage">Stage</label>
              <select
                id="phone-stage"
                value={phoneStage}
                onChange={(e) => setPhoneStage(e.target.value as Stage)}
                className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]} ({apps.data?.counts[s] ?? 0})</option>)}
              </select>
              {items.filter((a) => a.stage === phoneStage).length === 0 ? (
                <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">No jobs in {STAGE_LABEL[phoneStage].toLowerCase()}</p>
              ) : (
                <ul className="space-y-2">{items.filter((a) => a.stage === phoneStage).map((a) => <ApplicationCard key={a.id} app={a} canWrite={canWrite} onMove={onMove} />)}</ul>
              )}
            </div>
          </>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Job</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead className="hidden sm:table-cell">Fit</TableHead>
                  <TableHead className="hidden md:table-cell">Next step</TableHead>
                  <TableHead className="hidden sm:table-cell">Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="max-w-[320px]">
                      <Link to={`/career/applications/${a.id}`} className="block rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="line-clamp-1 break-words">{a.title}</span></Link>
                      <span className="block truncate text-xs text-muted-foreground">{a.company_name}</span>
                    </TableCell>
                    <TableCell><StatusBadge tone={STAGE_TONE[a.stage]}>{STAGE_LABEL[a.stage]}</StatusBadge></TableCell>
                    <TableCell className="hidden sm:table-cell">{a.fit_score !== null ? <StatusBadge tone={scoreTone(a.fit_score)}>{a.fit_score}</StatusBadge> : <span className="text-xs text-muted-foreground">Not checked</span>}</TableCell>
                    <TableCell className="hidden max-w-[260px] truncate text-sm text-muted-foreground md:table-cell">{a.next_step ?? ""}</TableCell>
                    <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground sm:table-cell">{relativeDay(a.updated_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
      <AddJobDialog open={adding} onOpenChange={setAdding} />
    </PageContainer>
  );
}
