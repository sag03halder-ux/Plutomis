"use client";

/**
 * Settings > Business profile > Brain check. The audit of the whole setup against your SOPs and Business profile: a health score explained by its
 * components, a to-do list ordered by severity, and the findings grouped by area with the evidence on both sides and Fix, Snooze and Dismiss. "Fill from
 * your SOPs" opens the review screen where every proposed profile field is decided one by one. Nothing here changes a setting by itself.
 */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangleIcon, BrainIcon, Loader2Icon, PlayIcon, SettingsIcon, SparklesIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { CountChip, EmptyState, SectionCard, SegmentedFilter, StatusBadge, toneSolid, toneText } from "@/components/ds";
import { dismissFinding, reopenFinding, runCheck, snoozeFinding, type Finding, type FindingStatus } from "@/lib/api/brain-check-api";
import { useBrainFill, useBrainFindings, useBrainOverview, useInvalidateBrain } from "@/hooks/useBrainCheck";
import { CreditsMeter } from "@/components/credits/CreditsMeter";
import { formatDate, SETTINGS_USAGE_PATH } from "@/components/credits/format";
import { useEnforcedCredits } from "@/hooks/useAiCredits";
import { cn } from "@/lib/utils";
import { BrainSettingsDialog } from "./BrainSettingsDialog";
import { FillReview } from "./FillReview";
import { FindingCard } from "./FindingCard";
import { AREA_ORDER, SEVERITY_LABEL, SEVERITY_TONE, SKIPPED_LABEL, modelStateText, plural, scoreTone, skipReason } from "./format";
import { FixDialog } from "./FixDialog";

export default function BrainCheckTab() {
  const [params, setParams] = useSearchParams();
  const overview = useBrainOverview();
  const credits = useEnforcedCredits(); // null unless AI credits are enforced: then credits lead and the daily model limit is a safety limit
  const noCredits = !!credits && !credits.unlimited && credits.state === "exhausted";
  const [status, setStatus] = useState<FindingStatus>("open");
  const findings = useBrainFindings(status);
  const fill = useBrainFill();
  const invalidate = useInvalidateBrain();
  const [fixing, setFixing] = useState<Finding | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [useModel, setUseModel] = useState<boolean | null>(null);
  const fillOpen = params.get("fill") === "1";
  const setFillOpen = (on: boolean) => {
    const next = new URLSearchParams(params);
    if (on) next.set("fill", "1"); else next.delete("fill");
    setParams(next, { replace: true });
  };

  const o = overview.data;
  const wantModel = useModel ?? o?.settings.model_checks_enabled ?? false;
  const run = useMutation({
    mutationFn: () => runCheck({ include_model: wantModel }),
    onSuccess: (r) => {
      invalidate();
      toast.success(r.reused ? "Nothing changed since the last check" : `Checked: ${plural(r.run.findings_open, "open finding", "open findings")}`, {
        description: r.run.skipped.length ? `${r.run.skipped.map((s) => SKIPPED_LABEL[s.check] ?? s.check).join(", ")} skipped.` : undefined,
      });
    },
    onError: (e: Error) => toast.error(e.message || "The check could not run"),
  });
  const decide = useMutation({
    mutationFn: async (a: { kind: "dismiss" | "snooze" | "reopen"; f: Finding; days?: number }) => {
      if (a.kind === "dismiss") return dismissFinding(a.f.id);
      if (a.kind === "snooze") return snoozeFinding(a.f.id, a.days ?? 7);
      return reopenFinding(a.f.id);
    },
    onSuccess: (_r, a) => {
      invalidate();
      toast.success(a.kind === "dismiss" ? "Dismissed. It stays dismissed until you reopen it." : a.kind === "snooze" ? `Snoozed for ${a.days} days` : "Reopened");
    },
    onError: (e: Error) => toast.error(e.message || "Could not save"),
  });

  const grouped = useMemo(() => {
    const by = new Map<string, Finding[]>();
    for (const f of findings.data ?? []) by.set(f.area, [...(by.get(f.area) ?? []), f]);
    return AREA_ORDER.filter((a) => by.has(a)).map((a) => ({ area: a, label: by.get(a)![0]!.area_label, items: by.get(a)! }));
  }, [findings.data]);

  if (fillOpen) return <FillReview onBack={() => setFillOpen(false)} />;

  if (overview.isError && !o) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertTriangleIcon className="size-4" />
        <AlertTitle>We could not load the Brain check</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          Your settings are untouched. {overview.error instanceof Error ? overview.error.message : ""}
          <Button variant="outline" size="sm" onClick={() => overview.refetch()}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!o) return <BrainSkeleton />;

  const last = o.last_run;
  const running = !!o.running || run.isPending;
  const can = o.permissions;
  const pendingFill = (fill.data?.profile_fill?.counts.pending ?? 0) + (fill.data?.settings_sync?.counts.pending ?? 0);
  const totalOpen = o.open.high + o.open.medium + o.open.low + o.open.info;
  const tone = scoreTone(last?.score ?? null);
  const counts: Record<FindingStatus, number> = { open: totalOpen, snoozed: o.snoozed, dismissed: o.dismissed, fixed: o.fixed };
  const budgetPct = Math.min(100, Math.round((o.budget.used.calls / Math.max(1, o.budget.limits.day_max_calls)) * 100));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><BrainIcon className="size-6 text-primary" aria-hidden /> Brain check</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">Compares your setup with your SOPs and Business profile. It finds what disagrees and proposes a fix. Nothing changes until you confirm it.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setFillOpen(true)}>
            <SparklesIcon /> Fill from your SOPs {pendingFill > 0 && <CountChip className="ml-1 bg-primary/10 text-primary">{pendingFill}</CountChip>}
          </Button>
          {can.can_configure && <Button variant="ghost" size="icon" aria-label="Brain check settings" title="Settings" onClick={() => setSettingsOpen(true)}><SettingsIcon /></Button>}
          <Button onClick={() => run.mutate()} disabled={!can.can_run || running} title={can.can_run ? undefined : "Viewers can read the Brain check but not run it"}>
            {running ? <Loader2Icon className="animate-spin" /> : <PlayIcon />} {running ? "Checking" : "Run check"}
          </Button>
        </div>
      </div>

      {fill.data?.sop_changed.changed && (
        <Alert>
          <SparklesIcon className="size-4" />
          <AlertTitle>Your SOP changed since the last fill</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {fill.data.sop_changed.docs.slice(0, 3).map((d) => `${d.title} (${d.reason})`).join(", ")}. Read it again to see what is new for your profile.
            <Button size="sm" variant="outline" onClick={() => setFillOpen(true)}>Review changes</Button>
          </AlertDescription>
        </Alert>
      )}

      {/* what the run costs and what it covers */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg border bg-muted/30 px-4 py-2.5 text-sm" aria-live="polite">
        <p className="text-muted-foreground">
          {running ? <span className="inline-flex items-center gap-2"><Loader2Icon className="size-3.5 animate-spin" /> Checking your setup against your SOPs</span>
            : last ? <>Last checked {last.finished_at ? formatDistanceToNow(new Date(last.finished_at), { addSuffix: true }) : "just now"}{last.cached ? ", nothing had changed" : ""}. {modelStateText(last.model_state, !!credits)}.</>
            : "Not checked yet."}
          {o.pending_change && !running && <span> Your SOP or profile changed, a check will run soon.</span>}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {can.can_run && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={wantModel} onCheckedChange={setUseModel} disabled={o.budget.state === "exhausted"} aria-label="Also run the checks that need the model" />
              Also judge pricing, bot setup and contradictions
            </label>
          )}
          {credits && <CreditsMeter variant="chip" />}
          <span className="inline-flex items-center gap-2 text-xs text-muted-foreground" title={`Resets ${new Date(o.budget.resets_at).toUTCString()}`}>
            {credits ? "Safety limit" : "Model today"} {o.budget.used.calls} of {o.budget.limits.day_max_calls} {credits ? "model calls today" : "calls"}
            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"><span className={cn("block h-full rounded-full", o.budget.state === "exhausted" ? toneSolid.danger : "bg-primary")} style={{ width: `${budgetPct}%` }} /></span>
          </span>
        </div>
      </div>
      {noCredits && (
        <Alert variant="destructive" data-testid="brain-credits-exhausted">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>Your AI credits are used up</AlertTitle>
          <AlertDescription>Checks that need the model are paused until your credits reset{credits?.resets_at ? ` on ${formatDate(credits.resets_at)}` : ""}. The other checks still run. <Link to={SETTINGS_USAGE_PATH} className="font-medium underline underline-offset-2">{credits?.can_buy ? "Add credits" : "See usage"}</Link></AlertDescription>
        </Alert>
      )}
      {o.budget.state === "exhausted" && (
        <Alert className="border-warning/40">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>{credits ? "The daily safety limit for the Brain is reached" : "The model budget for today is used up"}</AlertTitle>
          <AlertDescription>Checks that need the model are paused until midnight UTC{credits ? ", even if you still have credits" : ""}. The other checks still run. {can.can_configure ? `You can raise the ${credits ? "limit" : "budget"} in the settings.` : `An admin can raise the ${credits ? "limit" : "budget"}.`}</AlertDescription>
        </Alert>
      )}
      {last?.status === "failed" || (last?.skipped.length ?? 0) > 0 ? (
        <p className="text-xs text-muted-foreground">Skipped in the last check: {last!.skipped.map((s) => `${SKIPPED_LABEL[s.check] ?? s.check} (${skipReason(s.reason, !!credits)})`).join("; ")}.</p>
      ) : null}

      {/* health */}
      {!last ? (
        <EmptyState
          variant="first-use" icon={BrainIcon} title="Run your first check"
          description="It reads your messages, campaigns, bot, content setup and calendar, and compares them with your Business profile and SOPs. It takes a few seconds and costs nothing."
          action={can.can_run ? { label: "Run check", onClick: () => run.mutate() } : undefined}
        />
      ) : (
        <SectionCard title="SOP health" description="A score from 0 to 100. Each open finding costs points in the part it belongs to; dismissed and snoozed findings do not count.">
          <div className="grid gap-6 md:grid-cols-[11rem_1fr]">
            <div className="space-y-1">
              <p className={cn("text-5xl font-semibold tabular-nums leading-none", toneText[tone])} aria-label={`Score ${last.score ?? "unknown"} out of 100`}>{last.score ?? "-"}<span className="ml-1 text-base font-normal text-muted-foreground">/100</span></p>
              <p className="text-xs text-muted-foreground">{plural(totalOpen, "open finding", "open findings")}</p>
              {last.basis === "deterministic_only" && <p className="text-xs text-muted-foreground">Judged checks have not run.</p>}
            </div>
            <ul className="space-y-3">
              {last.components.map((c) => (
                <li key={c.id} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
                    <span className="font-medium">{c.label}</span>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      {c.open.high > 0 && <span className={toneText.danger}>{c.open.high} high</span>}
                      {c.open.medium > 0 && <span className={toneText.warning}>{c.open.medium} medium</span>}
                      {c.open.low > 0 && <span>{c.open.low} low</span>}
                      <span className="w-8 text-right tabular-nums text-foreground">{c.score}</span>
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${c.label}: ${c.score} out of 100`}>
                    <div className={cn("h-full rounded-full", toneSolid[scoreTone(c.score)])} style={{ width: `${c.score}%` }} />
                  </div>
                  <p className="text-xs text-muted-foreground">{c.note}</p>
                </li>
              ))}
            </ul>
          </div>
          {o.todo.length > 0 && (
            <div className="mt-5 border-t pt-4">
              <h3 className="mb-2 text-sm font-semibold">Do these first</h3>
              <ol className="space-y-1.5">
                {o.todo.slice(0, 5).map((t) => (
                  <li key={t.id}>
                    <a href={`#finding-${t.id}`} onClick={() => setStatus("open")} className="flex items-start gap-2 rounded-md px-1 py-0.5 text-sm hover:bg-muted/50">
                      <StatusBadge tone={SEVERITY_TONE[t.severity]} className="mt-0.5">{SEVERITY_LABEL[t.severity]}</StatusBadge>
                      <span className="min-w-0 break-words">{t.title}</span>
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </SectionCard>
      )}

      {/* findings (nothing to list before the first check) */}
      {last && <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold">Findings</h3>
          <SegmentedFilter
            label="Show findings" value={status} onChange={(v) => setStatus(v as FindingStatus)}
            options={[{ value: "open", label: "Open", count: counts.open }, { value: "snoozed", label: "Snoozed", count: counts.snoozed }, { value: "dismissed", label: "Dismissed", count: counts.dismissed }, { value: "fixed", label: "Fixed", count: counts.fixed }]}
          />
        </div>
        {findings.isLoading ? (
          <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32 w-full" />)}</div>
        ) : findings.isError ? (
          <EmptyState variant="error" title="Could not load the findings" description="Your settings are untouched." action={{ label: "Try again", onClick: () => void findings.refetch() }} />
        ) : grouped.length === 0 ? (
          <EmptyState
            variant={status === "open" ? "first-use" : "no-results"}
            title={status === "open" ? "Nothing needs fixing" : `No ${status} findings`}
            description={status === "open" ? "Your setup agrees with your SOPs and red lines as far as the checks can tell." : undefined}
          />
        ) : (
          grouped.map((g) => (
            <section key={g.area} className="space-y-3" aria-label={g.label}>
              <h4 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">{g.label} <CountChip>{g.items.length}</CountChip></h4>
              {g.items.map((f) => (
                <FindingCard
                  key={f.id} f={f} canRun={can.can_run} canApply={can.can_apply} busy={decide.isPending}
                  onFix={setFixing} onDismiss={(x) => decide.mutate({ kind: "dismiss", f: x })} onSnooze={(x, days) => decide.mutate({ kind: "snooze", f: x, days })} onReopen={(x) => decide.mutate({ kind: "reopen", f: x })}
                />
              ))}
            </section>
          ))
        )}
      </div>}

      <FixDialog finding={fixing} onClose={() => setFixing(null)} />
      <BrainSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} settings={o.settings} />
    </div>
  );
}

function BrainSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading the Brain check">
      <div className="space-y-2"><Skeleton className="h-8 w-48" /><Skeleton className="h-4 w-full max-w-xl" /></div>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-52 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}
