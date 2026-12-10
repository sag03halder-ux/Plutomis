import { useState } from "react";
import { Briefcase, Building2, CalendarClock, Loader2, Lightbulb, MessageSquareText, Pencil, Play, Radar, Sparkles, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ds/SectionCard";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { InlineNotice } from "@/components/campaigns/targeting/InlineNotice";
import { ValueChip } from "@/components/campaigns/targeting/ValueChip";
import IcpFormFields from "@/components/leads/IcpFormFields";
import IcpSuggest from "@/components/leads/IcpSuggest";
import DailyBatchReview from "@/components/leads/DailyBatchReview";
import IcpInsightsCard from "@/components/leads/IcpInsightsCard";
import { intentTone } from "@/components/leads/lead-tones";
import { INTENT_LABEL } from "@/lib/dailyLeads";
import { leadsApi } from "@/lib/api/leads-api";
import { applySuggestion, buildIcpConfig, icpToForm, type IcpConfig, type IcpFormValues } from "@/lib/icpForm";

interface PreviewLead {
  name: string;
  headline: string | null;
  company: string | null;
  headcount: number | null;
  revenue_label: string;
  signal_summary: string;
  intent_level?: string;
  technologies?: string[];
  site_technologies?: string[];
  signals?: string[];
  evidence?: string[];
}

interface DailyIcpPanelProps {
  leadSheet: { id: string; icp_config?: Partial<IcpConfig> | null; icp_last_run_at?: string | null; icp_last_run_stats?: Record<string, any> | null; lead_count?: number };
  workspaceId: string | null | undefined;
  /** Reload the sheet and its leads after something changed. */
  onChanged: () => void;
}

/** Why a run ended, in words. */
const STOPPED_TEXT: Record<string, string> = {
  target: "reached the daily target",
  no_more_jobs: "ran out of matching jobs for now",
  budget: "paused at its LinkedIn call limit for one run and carries on by itself",
  rate_limited: "paused because LinkedIn asked us to slow down and carries on in about an hour",
  errors: "stopped after repeated errors",
  account_budget: "stopped because this LinkedIn account reached its daily limit for this feature",
};

/** What the daily job is doing about the day's target, from the saved result of its last run. Null when there is nothing to say. */
export function progressLines(stats: Record<string, any> | null | undefined, fallbackTarget = 14): string[] {
  if (!stats || stats.skipped || typeof stats.day_added !== "number") return [];
  const target = Number(stats.day_target ?? fallbackTarget);
  const lines: string[] = [`Today: ${stats.day_added} of ${target}.`];
  if (stats.day_added >= target) return lines;
  if (stats.exhausted) lines.push("It tried every matching job with the loosest filters. It starts again tomorrow.");
  else if (stats.stopped === "account_budget") lines.push("This LinkedIn account used its calls for today. It starts again tomorrow.");
  else lines.push(`It keeps trying ${stats.stopped === "rate_limited" || stats.stopped === "errors" ? "every hour" : "every 15 minutes"} until it has ${target} new people, without repeating anyone.`);
  const level = Number(stats.next_relax_level ?? 0);
  if (level >= 2) lines.push("To get there it now also accepts companies outside your industries and a wider company size. Each such lead says so.");
  else if (level >= 1) lines.push("To get there it now also accepts companies outside your industries. Each such lead says so.");
  return lines;
}

/** One row of the saved ICP: an icon tile, what it is, and its values as chips or a sentence. */
function Line({ icon: Icon, label, children }: { icon: typeof Building2; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <span aria-hidden className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
        <dd className="mt-1 min-w-0 break-words text-sm text-foreground">{children}</dd>
      </div>
    </div>
  );
}

function Chips({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((x, i) => (
        <li key={`${x}-${i}`} className="max-w-full">
          <ValueChip label={x} />
        </li>
      ))}
    </ul>
  );
}

/** The Targeting tab of a Daily ICP leads sheet: who we look for, what the last run did, and buttons to preview or run now. */
export default function DailyIcpPanel({ leadSheet, workspaceId, onChanged }: DailyIcpPanelProps) {
  const icp = leadSheet.icp_config ?? null;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<IcpFormValues>(icpToForm(icp));
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<"preview" | "add" | null>(null);
  const [preview, setPreview] = useState<{ leads: PreviewLead[]; stats: Record<string, any>; suggestions: string[] } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const save = async () => {
    if (!workspaceId) return;
    const built = buildIcpConfig(form);
    if ("error" in built) {
      toast.error(built.error);
      return;
    }
    setSaving(true);
    const { error } = await leadsApi.updateLeadSheet(leadSheet.id, { icp_config: built.config, workspace_id: workspaceId } as any);
    setSaving(false);
    if (error) {
      toast.error("Could not save", { description: error.message });
      return;
    }
    toast.success("Saved");
    setEditing(false);
    onChanged();
  };

  const run = async (dryRun: boolean) => {
    if (!workspaceId) return;
    setRunning(dryRun ? "preview" : "add");
    if (dryRun) setPreview(null);
    const { data, error } = await leadsApi.runDailyLeads(leadSheet.id, workspaceId, dryRun);
    setRunning(null);
    if (error) {
      toast.error(dryRun ? "Could not preview" : "Could not add leads", { description: error.message });
      return;
    }
    const status = data?.status;
    if (status === "backlog") return void toast.info("Review the leads already waiting in this sheet first");
    if (status === "already_running") return void toast.info("A run is already in progress");
    if (status && status !== "ok") return void toast.error(`Could not run: ${String(status).replace(/_/g, " ")}`);
    if (dryRun) {
      setPreview({ leads: data?.leads ?? [], stats: data?.stats ?? {}, suggestions: data?.suggestions ?? [] });
    } else {
      toast.success(`Added ${data?.inserted ?? 0} leads`);
      setPreview(null);
      setRefreshKey((k) => k + 1);
      onChanged();
    }
  };

  const stats = leadSheet.icp_last_run_stats;
  const hints: string[] = preview?.suggestions ?? (Array.isArray(stats?.suggestions) ? stats.suggestions : []);
  const lastRun = leadSheet.icp_last_run_at ? new Date(leadSheet.icp_last_run_at).toLocaleString() : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <SectionCard
        title={<span className="flex items-center gap-2"><Sparkles aria-hidden className="size-4 text-primary" /> Daily ICP leads</span>}
        description="Every day, by itself, we look for companies hiring for what you sell, find the decision makers there and add them to this sheet. Add this sheet to a campaign and start it: from then on each day's new people go into the campaign automatically, inside its limits and working hours. Until then nobody is contacted."
        actions={
          !editing ? (
            <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => { setForm(icpToForm(icp)); setEditing(true); }}>
              <Pencil aria-hidden /> Edit
            </Button>
          ) : undefined
        }
      >
        {editing ? (
          <div className="space-y-4">
            <IcpSuggest workspaceId={workspaceId} onSuggestion={(suggestion) => setForm((prev) => applySuggestion(prev, suggestion))} />
            <IcpFormFields values={form} onChange={(patch) => setForm((prev) => ({ ...prev, ...patch }))} idPrefix="icp-edit" workspaceId={workspaceId ?? undefined} />
            <div className="flex flex-wrap gap-2">
              <Button onClick={save} disabled={saving} className="max-sm:h-11">{saving ? <><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />Saving...</> : "Save"}</Button>
              <Button variant="outline" onClick={() => setEditing(false)} disabled={saving} className="max-sm:h-11">Cancel</Button>
            </div>
          </div>
        ) : icp ? (
          <dl className="divide-y">
            <Line icon={Radar} label="Where leads come from">
              {[icp.sources?.champions ? "People who know you and changed jobs" : null, icp.sources?.posts ? "People posting about the problem" : null, icp.sources?.hiring !== false ? "Companies hiring for the role" : null].filter(Boolean).join(", ")}
            </Line>
            {icp.sources?.posts && <Line icon={MessageSquareText} label="What they write"><Chips items={icp.post_keywords ?? []} /></Line>}
            {icp.sources?.hiring !== false && <Line icon={Briefcase} label="Jobs that signal a buyer"><Chips items={icp.job_keywords ?? []} /></Line>}
            <Line icon={Building2} label="Company size">
              {icp.headcount_min || icp.headcount_max ? `${icp.headcount_min ?? "any"} to ${icp.headcount_max ?? "any"} employees` : "Any size"}
            </Line>
            <Line icon={Building2} label="Industries">{icp.industries?.length ? <Chips items={icp.industries} /> : "Any"}</Line>
            <Line icon={Users} label="Decision makers">{icp.decision_maker_titles?.length ? <Chips items={icp.decision_maker_titles} /> : "Owners, CEOs, presidents, VPs and directors, most senior first"}</Line>
            <Line icon={CalendarClock} label="New leads per day"><span className="tabular-nums">{icp.daily_target ?? 14}</span></Line>
          </dl>
        ) : (
          <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">This sheet has no ICP yet. Use Edit to describe your ideal customer.</p>
        )}
      </SectionCard>

      {!editing && (
        <SectionCard title="Run" description="Preview shows who would be added and saves nothing. Add today's leads saves them to this sheet.">
          <div className="space-y-4">
            <p className="text-sm">
              <span className="text-muted-foreground">Last run: </span>
              {lastRun ? (
                stats?.skipped ? `${lastRun}, skipped (${String(stats.skipped).replace(/_/g, " ")})`
                  : `${lastRun}, added ${stats?.added ?? 0} of ${stats?.target ?? icp?.daily_target ?? 14}${stats?.stopped ? `, ${STOPPED_TEXT[stats.stopped] ?? stats.stopped}` : ""}`
              ) : "not yet"}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => run(true)} disabled={!icp || running !== null} className="max-sm:h-11">
                {running === "preview" ? <><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />Looking...</> : <><Play aria-hidden />Preview leads</>}
              </Button>
              <Button onClick={() => run(false)} disabled={!icp || running !== null} className="max-sm:h-11">
                {running === "add" ? <><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />Adding...</> : "Add today's leads"}
              </Button>
            </div>
            {progressLines(stats, icp?.daily_target).length > 0 && (
              <p className="text-sm text-muted-foreground" data-testid="icp-progress">{progressLines(stats, icp?.daily_target).join(" ")}</p>
            )}
            {running && <InlineNotice tone="info">This takes a minute or two: we pace our requests to LinkedIn.</InlineNotice>}
            {hints.length > 0 && (
              <InlineNotice tone="info" title="To find more leads">
                <ul className="mt-1 list-disc space-y-0.5 pl-4">{hints.map((h) => <li key={h}>{h}</li>)}</ul>
              </InlineNotice>
            )}
          </div>
        </SectionCard>
      )}

      {preview && !editing && (
        <SectionCard
          title={
            preview.leads.length
              ? `${preview.leads.length} leads we would add (nothing was saved)`
              : `No leads found this time${preview.stats.stopped ? `: the run ${STOPPED_TEXT[preview.stats.stopped] ?? preview.stats.stopped}` : ""}`
          }
          description={
            preview.leads.length > 0 && preview.stats.stopped && preview.stats.stopped !== "target"
              ? `The run ${STOPPED_TEXT[preview.stats.stopped] ?? preview.stats.stopped}, so this is fewer than ${preview.stats.target ?? icp?.daily_target ?? 14}.`
              : undefined
          }
          flush={preview.leads.length > 0}
          as="h3"
        >
          {preview.leads.length > 0 && (
            <ul className="divide-y border-t">
              {preview.leads.map((l, i) => (
                <li key={`${l.name}-${i}`} className="space-y-0.5 px-4 py-3 text-sm md:px-5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{l.name}</span>
                    {l.company && <span className="text-muted-foreground">{l.company}</span>}
                    {l.intent_level && <StatusBadge tone={intentTone(l.intent_level)}>{INTENT_LABEL[l.intent_level] ?? l.intent_level}</StatusBadge>}
                  </div>
                  {l.headline && <div className="truncate text-muted-foreground">{l.headline}</div>}
                  <div className="text-xs text-muted-foreground">{l.signal_summary}</div>
                  {l.signals && l.signals.length > 0 && <div className="text-xs text-muted-foreground">Signals: {l.signals.join("; ")}</div>}
                  {l.technologies && l.technologies.length > 0 && <div className="text-xs text-muted-foreground">Mentions: {l.technologies.join(", ")}</div>}
                  {l.site_technologies && l.site_technologies.length > 0 && <div className="text-xs text-muted-foreground">On their website: {l.site_technologies.join(", ")}</div>}
                  {l.evidence && l.evidence.length > 0 && <div className="text-xs text-muted-foreground">{l.evidence.join(". ")}</div>}
                </li>
              ))}
            </ul>
          )}
          {preview.leads.length === 0 && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><Lightbulb aria-hidden className="size-4" /> Try broader jobs or a wider company size, then preview again.</p>
          )}
        </SectionCard>
      )}

      {!editing && icp && (
        <div className="space-y-4">
          <DailyBatchReview leadSheetId={leadSheet.id} workspaceId={workspaceId} refreshKey={refreshKey} onChanged={onChanged} />
          <IcpInsightsCard leadSheetId={leadSheet.id} workspaceId={workspaceId} refreshKey={refreshKey} />
        </div>
      )}
    </div>
  );
}
