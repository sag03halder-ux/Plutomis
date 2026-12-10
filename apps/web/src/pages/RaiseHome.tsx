"use client";

/**
 * Raise overview: the cockpit of a raise. The one next step, the funnel of the pipeline (where investors drop off), the deck and how often it was opened,
 * where the matches stand, and the setup checklist. One request (GET /summary) fills all of it. Nothing here sends anything.
 * Part of the Funding suite (behind the FUNDING_SUITE workspace flag, gated by the shell).
 */
import { Link } from "react-router-dom";
import { ArrowRight, Eye, FileText, Target as TargetIcon } from "lucide-react";
import { PageContainer, PageHeader, SectionCard, StatusBadge } from "@/components/ds";
import { formatDay } from "@/components/crm/crm-format";
import { Checklist } from "@/components/raise/Checklist";
import { RaiseNav } from "@/components/raise/RaiseNav";
import { RaiseError } from "@/components/raise/RaiseStates";
import { usePrefetchRaise, useRaiseSummary } from "@/components/raise/raise-hooks";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { RaiseSummary } from "@/lib/api/funding-raise-api";
import { PASS_REASON_LABEL, STATUS_LABEL, STATUS_TONE, checklist, deckViews, funnelBars, inputOf, nextAction, pipelineFacts, profileIsReady, profileSummaryLine } from "@/lib/funding-raise";
import { sectorLabel } from "@/lib/fundraising";
import { cn } from "@/lib/utils";

function NextStep({ s, canWrite }: { s: RaiseSummary; canWrite: boolean }) {
  const a = nextAction(s);
  const prefetch = usePrefetchRaise();
  return (
    <section aria-label="Next step" className="flex flex-col gap-4 rounded-xl border border-primary/30 bg-primary/5 p-5 sm:flex-row sm:items-center sm:justify-between" data-testid="next-step" data-action={a.id}>
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-primary">Next step</p>
        <h2 className="text-lg font-semibold leading-7">{a.title}</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">{a.detail}</p>
      </div>
      {(canWrite || a.id !== "profile") && (
        <Button asChild size="lg" className="shrink-0 max-sm:h-11 max-sm:w-full" onPointerEnter={() => prefetch(a.to)} onFocus={() => prefetch(a.to)}>
          <Link to={a.to}>{a.cta} <ArrowRight aria-hidden /></Link>
        </Button>
      )}
    </section>
  );
}

/** The funnel as horizontal bars: each stage counted cumulatively, with the share that moved on from the stage before. */
function Funnel({ s }: { s: RaiseSummary }) {
  const bars = funnelBars(s.cuts);
  const passed = s.cuts.by_stage.find((x) => x.key === "passed")?.total ?? 0;
  const topReason = [...s.cuts.by_pass_reason].sort((a, b) => b.total - a.total)[0];
  const prefetch = usePrefetchRaise();
  return (
    <SectionCard
      title="Your pipeline"
      description="Each investor is counted at every stage they reached."
      actions={<Button asChild variant="outline" size="sm" className="max-sm:h-11" onPointerEnter={() => prefetch("/raise/pipeline")}><Link to="/raise/pipeline">Open pipeline</Link></Button>}
      className="lg:col-span-2"
    >
      {s.cuts.total === 0 ? (
        <div className="rounded-lg border border-dashed p-5 text-sm" data-testid="funnel-empty">
          <p className="font-medium">Your funnel starts here</p>
          <p className="mt-1 text-muted-foreground">Add investors from your matches. As you contact them, they reply and you meet them, this shows how many move on at each step, so you can see where your pitch loses people.</p>
        </div>
      ) : (
        <>
          <ol className="space-y-3" aria-label="Pipeline funnel" data-testid="funnel">
            {bars.map((b) => (
              <li key={b.key} data-testid={`bar-${b.key}`}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="font-medium">{b.label}</span>
                  <span className="tabular-nums text-muted-foreground">
                    <span className="font-semibold text-foreground">{b.count.toLocaleString()}</span>
                    {b.step !== null && <span className="ml-2 text-xs">{b.step}% of the step before</span>}
                  </span>
                </div>
                <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${b.label}: ${b.count}`}>
                  <div className={cn("h-full rounded-full", b.key === "total" ? "bg-primary/40" : "bg-primary")} style={{ width: `${b.count ? Math.max(b.share * 100, 2) : 0}%` }} />
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-sm text-muted-foreground" data-testid="funnel-passed">
            {passed === 0 ? "No investor has passed yet." : `${passed.toLocaleString()} passed${topReason ? `. Most often: ${PASS_REASON_LABEL[topReason.key as keyof typeof PASS_REASON_LABEL] ?? topReason.label} (${topReason.total})` : ""}.`}
          </p>
        </>
      )}
    </SectionCard>
  );
}

function DeckSummary({ s, canWrite }: { s: RaiseSummary; canWrite: boolean }) {
  const d = s.deck.deck;
  const v = deckViews(s.deck.links);
  return (
    <SectionCard title="Pitch deck" actions={<Button asChild variant="ghost" size="sm" className="max-sm:h-11"><Link to="/raise/profile#deck">{d ? "Manage" : canWrite ? "Upload" : "Open"}</Link></Button>}>
      {d ? (
        <div className="space-y-3" data-testid="deck-summary">
          <p className="flex min-w-0 items-center gap-2 text-sm font-medium"><FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="truncate" title={d.name}>{d.name}</span></p>
          <div className="flex items-baseline gap-2">
            <Eye className="size-4 self-center text-muted-foreground" aria-hidden />
            <span className="text-2xl font-semibold tabular-nums">{v.views.toLocaleString()}</span>
            <span className="text-sm text-muted-foreground">{v.views === 1 ? "view" : "views"}</span>
          </div>
          <p className="text-xs text-muted-foreground">{v.last ? `Last opened ${formatDay(v.last)}` : "Not opened yet"}. {v.active} active {v.active === 1 ? "link" : "links"}.</p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="deck-summary-empty">No deck yet. Upload it once, and every investor gets a private link that shows when it was opened.</p>
      )}
    </SectionCard>
  );
}

function MatchSummaryCard({ s }: { s: RaiseSummary }) {
  const m = s.matches;
  const prefetch = usePrefetchRaise();
  return (
    <SectionCard title="Matches" actions={<Button asChild variant="ghost" size="sm" className="max-sm:h-11" onPointerEnter={() => prefetch("/raise/matches")}><Link to="/raise/matches">Review</Link></Button>}>
      {m.state === "needs_profile" ? (
        <p className="text-sm text-muted-foreground">Set up your round and investors are ranked for it, each with the reasons.</p>
      ) : m.counts ? (
        <dl className="grid grid-cols-3 gap-2 text-center" data-testid="match-counts">
          {(["strong", "good", "stretch"] as const).map((k) => (
            <div key={k} className="rounded-lg bg-muted/50 px-2 py-2">
              <dt className="text-xs text-muted-foreground">{k === "strong" ? "Strong" : k === "good" ? "Good" : "Stretch"}</dt>
              <dd className="text-lg font-semibold tabular-nums">{m.counts![k].toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="space-y-2" role="status">
          <p className="flex items-center gap-2 text-sm"><TargetIcon className="size-4 text-muted-foreground" aria-hidden />Ranking investors for your round</p>
          {m.progress.total > 0 && <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, Math.round((m.progress.done / m.progress.total) * 100))}%` }} /></div>}
        </div>
      )}
    </SectionCard>
  );
}

function CockpitSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading your raise">
      <Skeleton className="h-32 w-full rounded-xl" />
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-72 rounded-xl lg:col-span-2" />
        <div className="space-y-4"><Skeleton className="h-36 rounded-xl" /><Skeleton className="h-32 rounded-xl" /></div>
      </div>
    </div>
  );
}

export default function RaiseHome() {
  const { canWrite } = useWorkspaceRole();
  const summary = useRaiseSummary();
  const s = summary.data;
  const p = s ? inputOf(s.profile.profile) : undefined;
  const ready = !!p && profileIsReady(p);

  return (
    <PageContainer width="default">
      <PageHeader
        title="Raise"
        documentTitle="Raise"
        description={ready ? <span data-testid="profile-line">{profileSummaryLine(p!, sectorLabel)}{p!.needs_lead ? ". Looking for a lead investor" : ""}</span> : "Your fundraise in one place: who fits, who you have reached, where they drop off."}
        status={p ? <StatusBadge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</StatusBadge> : undefined}
        tabs={<RaiseNav />}
      />

      {summary.isError ? (
        <RaiseError error={summary.error} what="your raise" onRetry={() => summary.refetch()} />
      ) : !s ? (
        <CockpitSkeleton />
      ) : (
        <div className="space-y-4 pb-8">
          <NextStep s={s} canWrite={canWrite} />
          <div className="grid gap-4 lg:grid-cols-3">
            <Funnel s={s} />
            <div className="flex flex-col gap-4">
              <DeckSummary s={s} canWrite={canWrite} />
              <MatchSummaryCard s={s} />
            </div>
          </div>
          <SectionCard title="Setup" description="Each step is ticked from what you have saved. Nothing is sent for you.">
            <Checklist
              items={checklist({ profile: p ?? null, business: s.profile.business, pipeline: pipelineFacts(s.cuts), templatesAdded: s.templates_added, deck: !!s.deck.deck })}
              canWrite={canWrite}
              onTemplatesAdded={() => summary.refetch()}
            />
          </SectionCard>
        </div>
      )}
    </PageContainer>
  );
}
