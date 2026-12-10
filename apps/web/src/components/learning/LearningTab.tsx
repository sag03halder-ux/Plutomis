"use client";

/**
 * Settings > Business profile > Learning. What the app learned from your conversations and meetings, as proposals you decide on: SOP additions, new bot
 * answers, rule and template changes, new red lines. Plus the signals behind them, A/B experiments on message wording, and the AI quality view. Nothing here
 * changes anything by itself, sends a message or touches a limit.
 */
import { formatDistanceToNow } from "date-fns";
import { useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangleIcon, LightbulbIcon, Loader2Icon, SearchCheckIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedFilter } from "@/components/ds";
import { runScan } from "@/lib/api/learning-api";
import { useEnforcedCredits } from "@/hooks/useAiCredits";
import { useInvalidateLearning, useLearningOverview } from "@/hooks/useLearning";
import { ExperimentsPanel } from "./ExperimentsPanel";
import { LearningSettingsDialog } from "./LearningSettingsDialog";
import { ProposalsPanel } from "./ProposalsPanel";
import { QualityPanel } from "./QualityPanel";
import { SignalsPanel } from "./SignalsPanel";

const SECTIONS = ["proposals", "signals", "experiments", "quality"] as const;
type Section = (typeof SECTIONS)[number];

function Skel() {
  return <div className="space-y-4" aria-busy="true" aria-label="Loading"><Skeleton className="h-9 w-72" /><Skeleton className="h-48 w-full" /><Skeleton className="h-48 w-full" /></div>;
}

export default function LearningTab() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("section");
  const section: Section = (SECTIONS as readonly string[]).includes(raw ?? "") ? (raw as Section) : "proposals";
  const overview = useLearningOverview();
  const invalidate = useInvalidateLearning();
  // With AI credits enforced the daily model limit is a safety limit. (Learning scans are not charged credits by the server, so no balance is shown here.)
  const credits = !!useEnforcedCredits();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const go = (s: string) => {
    const next = new URLSearchParams(params);
    if (s === "proposals") next.delete("section"); else next.set("section", s);
    setParams(next, { replace: true });
  };
  const scan = useMutation({
    mutationFn: runScan,
    onSuccess: (r) => {
      invalidate();
      const p = r.proposals;
      if (p.state === "ok" && p.created.length > 0) toast.success(`${p.created.length} ${p.created.length === 1 ? "proposal is" : "proposals are"} waiting for you`);
      else if (p.state === "budget") toast.warning(credits ? "The daily safety limit for Learning is reached. The signals were updated; try again tomorrow." : "The model budget for today is used up. The signals were updated; try again tomorrow.");
      else if (p.state === "unavailable") toast.warning("The model could not be reached. The signals were updated.");
      else toast.info(p.message ?? "Nothing new to propose");
      if (r.scan.failed_sources.length) toast.warning(`Some sources could not be read: ${r.scan.failed_sources.join(", ")}`);
    },
    onError: (e: Error) => toast.error(e.message || "The scan could not run"),
  });

  const o = overview.data;
  if (overview.isError && !o) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertTriangleIcon className="size-4" />
        <AlertTitle>We could not load Learning</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">Nothing was changed. {overview.error instanceof Error ? overview.error.message : ""} <Button variant="outline" size="sm" onClick={() => overview.refetch()}>Try again</Button></AlertDescription>
      </Alert>
    );
  }
  if (!o) return <Skel />;
  const can = o.permissions;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><LightbulbIcon className="size-6 text-primary" aria-hidden /> Learning</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">Your conversations and meetings keep showing the same objections, questions and edits. Here they become suggestions for your SOPs, bot answers, playbooks and templates. Nothing changes until an admin accepts it, and every change can be undone.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can.can_configure && <Button variant="ghost" size="icon" aria-label="Learning settings" title="Settings" onClick={() => setSettingsOpen(true)}><SettingsIcon /></Button>}
          <Button onClick={() => scan.mutate()} disabled={!can.can_scan || scan.isPending} title={can.can_scan ? undefined : "Viewers can read this but not start a scan"}>
            {scan.isPending ? <Loader2Icon className="animate-spin" /> : <SearchCheckIcon />} {scan.isPending ? "Looking" : "Look for improvements"}
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        {o.last_scan_at ? `Last looked ${formatDistanceToNow(new Date(o.last_scan_at), { addSuffix: true })}.` : "Not looked yet."}{" "}
        {o.settings.weekly_enabled ? "It also looks once a week." : "The weekly look is off."}
        {o.budget && (credits ? ` Daily safety limit: ${o.budget.used.calls} of ${o.budget.limits.day_max_calls} model calls today.` : ` Model today: ${o.budget.used.calls} of ${o.budget.limits.day_max_calls} calls.`)}
      </p>
      {o.budget?.state === "exhausted" && (
        <Alert className="border-warning/40">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>{credits ? "The daily safety limit for Learning is reached" : "The model budget for today is used up"}</AlertTitle>
          <AlertDescription>Looking for improvements still updates the signals, but no new proposals are written until midnight UTC.</AlertDescription>
        </Alert>
      )}

      <SegmentedFilter
        label="Learning sections" value={section} onChange={go}
        options={[
          { value: "proposals", label: "Proposals", count: o.proposals.proposed },
          { value: "signals", label: "Signals", count: o.signals.total },
          { value: "experiments", label: "Experiments" },
          { value: "quality", label: "AI quality" },
        ]}
      />

      {section === "proposals" && <ProposalsPanel overview={o} onScan={() => scan.mutate()} scanning={scan.isPending} />}
      {section === "signals" && <SignalsPanel overview={o} />}
      {section === "experiments" && <ExperimentsPanel overview={o} />}
      {section === "quality" && <QualityPanel />}
      <LearningSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} settings={o.settings} />
    </div>
  );
}
