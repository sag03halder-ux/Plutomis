"use client";

/**
 * Career home: where the search stands (counts per stage, applied this week, response rate), what needs doing (reminders due, interviews), new jobs from
 * the alerts, and the profile steps. A first visit explains the three steps. Career never applies for anyone, and says so.
 */
import { Link } from "react-router-dom";
import { BellIcon, CheckCircle2Icon, CircleIcon, CompassIcon, KanbanIcon, UserRoundIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { MetricTile, PageContainer, PageHeader, SectionCard, StatusBadge } from "@/components/ds";
import { CareerTabs } from "@/components/career/CareerTabs";
import { CareerError, CareerNotice, ReadOnlyNote } from "@/components/career/CareerStates";
import { STAGE_LABEL, STAGE_TONE, dateTime, relativeDay } from "@/components/career/career-format";
import { useCareerHome, useCreateApplication, useMarkJob, usePatchApplication } from "@/components/career/career-hooks";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { Application, HomeSummary } from "@/lib/api/career-api";

function FirstRun({ home }: { home: HomeSummary }) {
  const steps = [
    { icon: UserRoundIcon, title: "Tell Career what you want", text: "Add the roles you want and your resume text. Read your LinkedIn profile so the checks and drafts use your real experience.", to: "/career/profile", cta: "Set up my profile", done: home.profile.done === home.profile.total },
    { icon: CompassIcon, title: "Find jobs", text: "Search LinkedIn jobs with your own account. Save a search and turn on a daily alert for new ones.", to: "/career/jobs", cta: "Find jobs", done: false },
    { icon: KanbanIcon, title: "Track and prepare", text: "Each job you track gets a fit check, a tailored resume, a letter, the people to reach and interview prep.", to: "/career/tracker", cta: "Open the tracker", done: false },
  ];
  return (
    <section aria-labelledby="first-run" className="rounded-xl border bg-card p-5 sm:p-6">
      <h2 id="first-run" className="text-lg font-semibold">Start your job search in three steps</h2>
      <p className="mt-1 text-sm text-muted-foreground">Career never applies for you. You apply on the job's page, then mark the card Applied here.</p>
      <ol className="mt-5 grid gap-4 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="flex flex-col gap-3 rounded-lg border p-4">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary" aria-hidden>{i + 1}</span>
              <s.icon className="size-4 text-muted-foreground" aria-hidden />
            </div>
            <h3 className="font-medium">{s.title}</h3>
            <p className="flex-1 text-sm text-muted-foreground">{s.text}</p>
            <Button asChild variant={i === 0 ? "default" : "outline"} size="sm" className="self-start max-sm:h-11"><Link to={s.to}>{s.cta}</Link></Button>
          </li>
        ))}
      </ol>
    </section>
  );
}

function AppRow({ a, action }: { a: Application; action?: React.ReactNode }) {
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
      <Link to={`/career/applications/${a.id}`} className="min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="block truncate text-sm font-medium">{a.title}</span>
        <span className="block truncate text-xs text-muted-foreground">{a.company_name}{a.next_step ? ` · Next: ${a.next_step}` : ""}</span>
      </Link>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={STAGE_TONE[a.stage]}>{STAGE_LABEL[a.stage]}</StatusBadge>
        {a.reminder_at && <span className="text-xs text-muted-foreground" title={dateTime(a.reminder_at)}>{relativeDay(a.reminder_at)}</span>}
        {action}
      </div>
    </li>
  );
}

export default function CareerHome() {
  const { canWrite } = useWorkspaceRole();
  const home = useCareerHome();
  const patch = usePatchApplication();
  const create = useCreateApplication();
  const mark = useMarkJob();
  const h = home.data;

  return (
    <PageContainer width="wide">
      <div className="flex min-w-0 flex-col gap-6 pb-8">
        <PageHeader
          title="Career"
          documentTitle="Career"
          description="Your job search in one place: find jobs, track them, prepare, and reach the people who hire."
          actions={<Button asChild className="max-sm:h-11"><Link to="/career/jobs">Find jobs</Link></Button>}
          tabs={<CareerTabs />}
        />
        {!canWrite && <ReadOnlyNote />}
        <CareerNotice error={patch.error ?? create.error ?? mark.error} onDismiss={() => { patch.reset(); create.reset(); mark.reset(); }} />

        {home.isError ? (
          <CareerError error={home.error} what="your career overview" onRetry={() => home.refetch()} />
        ) : home.isLoading || !h ? (
          <div className="space-y-6" aria-busy="true" aria-label="Loading your career overview" role="status">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}</div>
            <div className="grid gap-4 lg:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-56 rounded-xl" />)}</div>
          </div>
        ) : h.total === 0 ? (
          <>
            <FirstRun home={h} />
            {h.new_jobs.items.length > 0 && <NewJobs h={h} canWrite={canWrite} onTrack={(id, t) => create.mutate({ linkedin_job_id: id }, { onSuccess: () => toast.success(`${t} is in your tracker`) })} onDismiss={(id) => mark.mutate({ id, dismissed: true })} />}
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
              <MetricTile label="Saved" value={h.counts.saved} />
              <MetricTile label="Applied" value={h.counts.applied} />
              <MetricTile label="Interviewing" value={h.counts.screening + h.counts.interview} detail={`${h.counts.screening} screening, ${h.counts.interview} interview`} />
              <MetricTile label="Offers" value={h.counts.offer} />
              <MetricTile label="Applied this week" value={h.applied_this_week} window="7 days" />
              <MetricTile
                label="Response rate"
                value={h.response_rate === null ? "None yet" : `${h.response_rate}%`}
                definition="Of the jobs you applied to, the share that reached screening, interview or offer."
                window="All time"
              />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <SectionCard title="Next up" description="Reminders that are due. Mark one done when you have handled it.">
                {h.due.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing due. {h.upcoming.length ? `Next reminder ${relativeDay(h.upcoming[0].reminder_at)}.` : "Set a reminder on a card to see it here."}</p>
                ) : (
                  <ul className="divide-y">
                    {h.due.map((a) => (
                      <AppRow key={a.id} a={a} action={canWrite ? (
                        <Button size="sm" variant="outline" className="gap-1 max-sm:h-11" disabled={patch.isPending} onClick={() => patch.mutate({ id: a.id, patch: { reminder_at: null } }, { onSuccess: () => toast.success("Reminder done") })} aria-label={`Mark the reminder for ${a.title} done`}>
                          <CheckCircle2Icon className="size-3.5" aria-hidden /> Done
                        </Button>
                      ) : undefined} />
                    ))}
                  </ul>
                )}
              </SectionCard>
              <SectionCard title="Interviews" description="Jobs at the interview stage. Open one for the interview prep.">
                {h.interviews.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No interviews yet. Reaching the hiring team for a job you applied to helps.</p>
                ) : (
                  <ul className="divide-y">{h.interviews.map((a) => <AppRow key={a.id} a={a} action={<Button asChild size="sm" variant="ghost" className="max-sm:h-11"><Link to={`/career/applications/${a.id}?tab=interview`}>Prepare</Link></Button>} />)}</ul>
                )}
              </SectionCard>
              <NewJobs h={h} canWrite={canWrite} onTrack={(id, t) => create.mutate({ linkedin_job_id: id }, { onSuccess: () => toast.success(`${t} is in your tracker`) })} onDismiss={(id) => mark.mutate({ id, dismissed: true })} />
              <SectionCard title="Get ready" description={`${h.profile.done} of ${h.profile.total} done. The checks and drafts only use what you add here.`} actions={<Button asChild size="sm" variant="outline" className="max-sm:h-11"><Link to="/career/profile">Open profile</Link></Button>}>
                <ul className="space-y-2">
                  {h.profile.steps.map((s) => (
                    <li key={s.key} className="flex items-center gap-2 text-sm">
                      {s.done ? <CheckCircle2Icon className="size-4 text-success-fg" aria-hidden /> : <CircleIcon className="size-4 text-muted-foreground" aria-hidden />}
                      <span className={s.done ? "text-muted-foreground line-through" : ""}>{s.label}</span>
                      <span className="sr-only">{s.done ? "done" : "to do"}</span>
                    </li>
                  ))}
                </ul>
                {h.targets.length > 0 && <p className="mt-3 truncate text-xs text-muted-foreground">Targeting: {h.targets.join(", ")}</p>}
              </SectionCard>
            </div>
            <p className="text-xs text-muted-foreground">Career never applies for you. You apply on the job's page, then mark the card Applied.</p>
          </>
        )}
      </div>
    </PageContainer>
  );
}

function NewJobs({ h, canWrite, onTrack, onDismiss }: { h: HomeSummary; canWrite: boolean; onTrack: (linkedinJobId: string, title: string) => void; onDismiss: (id: string) => void }) {
  return (
    <SectionCard
      title="New jobs from your alerts"
      description={h.searches.alerts_on ? `${h.searches.alerts_on} daily ${h.searches.alerts_on === 1 ? "alert is" : "alerts are"} on.` : "Turn on a daily alert on a saved search to see new jobs here."}
      actions={<Button asChild size="sm" variant="outline" className="max-sm:h-11"><Link to="/career/jobs?tab=alerts">See all</Link></Button>}
    >
      {h.new_jobs.items.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><BellIcon className="size-4" aria-hidden /> Nothing new right now.</p>
      ) : (
        <ul className="divide-y">
          {h.new_jobs.items.slice(0, 5).map((j) => (
            <li key={j.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{j.title}</p>
                <p className="truncate text-xs text-muted-foreground">{[j.company_name, j.location].filter(Boolean).join(" · ")}{j.posted_at ? ` · ${relativeDay(j.posted_at)}` : ""}</p>
              </div>
              {j.application_id ? (
                <StatusBadge tone="neutral">Tracked</StatusBadge>
              ) : canWrite ? (
                <div className="flex gap-1">
                  <Button size="sm" className="max-sm:h-11" onClick={() => onTrack(j.linkedin_job_id, j.title)} aria-label={`Track ${j.title}`}>Track</Button>
                  <Button size="sm" variant="ghost" className="gap-1 max-sm:h-11" onClick={() => onDismiss(j.id)} aria-label={`Dismiss ${j.title}`}><XIcon className="size-3.5" aria-hidden /> Dismiss</Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
