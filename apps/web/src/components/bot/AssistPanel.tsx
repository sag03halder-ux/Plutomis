"use client";

/**
 * Assist and the guard rails, for the workspace Bot page and a campaign's Bot tab: what actually runs (and why Assist is on hold), the
 * automatic sends and new conversations used today against their limits, the daily model budget, the sampled review list, the pause and
 * anomaly state with a resume button, and (owners and admins, workspace page) the settings. Plain words; every number has its limit.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircleIcon, BotIcon, CircleCheckIcon, PauseCircleIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { CreditsMeter } from "@/components/credits/CreditsMeter";
import { useEnforcedCredits } from "@/hooks/useAiCredits";
import { useAutonomyActions, useAutonomyEvents, useAutonomyStatus } from "@/hooks/useBotAutonomy";
import type { AssistSettings, AssistSettingsPatch, AutonomyStatus } from "@/lib/api/bot-api";
import { compact, describeEvent, formatCount, shareOf, toneOf } from "@/lib/bot-autonomy";
import { timeAgo } from "@/lib/bot-queue";
import { cn } from "@/lib/utils";
import { FieldBlock, Section } from "./BotBits";

const TONE_BAR: Record<string, string> = { ok: "", warn: "[&>div]:bg-amber-500", full: "[&>div]:bg-destructive" };

function Meter({ label, used, limit, note }: { label: string; used: number; limit: number; note?: string }) {
  const share = shareOf(used, limit);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">{formatCount(used)} of {formatCount(limit)}</span>
      </div>
      <Progress value={share * 100} className={cn("h-2", TONE_BAR[toneOf(share)])} aria-label={`${label}: ${used} of ${limit}`} />
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

/** The platform's own checks: never a test the person runs, never an instruction. Shown while they finish. */
export const CHECKS_LINE = "We are finishing our own checks on your bot, so replies stay as drafts until they are done.";
const CHECK_CODES = new Set(["gate", "autopilot_gate"]);

/** One sentence: what the bot does with replies right now. Holds caused only by the platform's own checks read as one neutral line. */
export function runningLine(s: AutonomyStatus): { text: string; tone: "ok" | "hold" | "neutral" } {
  if (s.configured === "off") return { text: "The bot is off. It does not draft or send anything.", tone: "neutral" };
  const autopilot = s.configured === "autopilot" && !!s.autopilot?.engine_on;
  if (s.configured === "suggest" || (s.configured === "autopilot" && !autopilot)) return { text: "Suggest. The bot writes drafts and you send them. Nothing goes out by itself.", tone: "neutral" };
  const name = autopilot ? "Autopilot" : "Assist";
  if (autopilot && s.running === "autopilot") return { text: "Autopilot is on. The bot replies and books by itself inside your limits and hands the rest to you.", tone: "ok" };
  if (!autopilot && s.running === "assist") return { text: "Assist is on. Low-risk answers go out by themselves, everything else waits for you.", tone: "ok" };
  const other = s.hold_reasons.filter((r) => !CHECK_CODES.has(r.code));
  if (other.length === 0) {
    if (autopilot && s.running === "assist") return { text: "Autopilot is on. We are finishing our own checks on your bot, so for now only low-risk answers go out by themselves.", tone: "neutral" };
    return { text: `${name} is on. ${CHECKS_LINE}`, tone: "neutral" };
  }
  return { text: `${name} is on hold, so the bot only drafts. ${other[0]!.message}`.trim(), tone: "hold" };
}

export function AssistStatusBlock({ s, canResume, onResume, resuming, campaignId }: { s: AutonomyStatus; canResume: boolean; onResume: (campaignId: string) => void; resuming: boolean; campaignId: string | null }) {
  const line = runningLine(s);
  // holds other than the platform's own checks (those read as the one neutral line above)
  const holds = s.configured === "assist" ? s.hold_reasons.filter((r) => !CHECK_CODES.has(r.code)) : [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
        {line.tone === "ok" ? <CircleCheckIcon className="size-5 shrink-0 text-emerald-600" aria-hidden /> : line.tone === "neutral" ? <BotIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden /> : <PauseCircleIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
        <p className="min-w-0 flex-1 text-sm">{line.text}</p>
        {holds.length > 1 && <Badge variant="outline">{holds.length} things on hold</Badge>}
      </div>
      {holds.length > 1 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
          {holds.map((r) => <li key={r.code}>{r.message}</li>)}
        </ul>
      )}
      {s.assist_pause && campaignId && (
        <Alert>
          <PauseCircleIcon className="size-4" />
          <AlertTitle>Assist is paused for this campaign</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {s.assist_pause.detail ?? "Too many replies were marked bad."} The bot keeps drafting and you approve each message.
            {canResume ? <Button size="sm" variant="outline" disabled={resuming} onClick={() => onResume(campaignId)}>Resume Assist</Button> : <span>An owner or admin can resume it.</span>}
          </AlertDescription>
        </Alert>
      )}
      {s.anomaly?.paused && (
        <Alert variant="destructive">
          <AlertCircleIcon className="size-4" />
          <AlertTitle>The guard rails paused this campaign</AlertTitle>
          <AlertDescription>
            {s.anomaly.latest?.findings[0]?.message ?? "Something looked wrong."} Nothing is sent. Look at the conversations, then resume the bot with the pause switch on the Safety tab.
          </AlertDescription>
        </Alert>
      )}
      {!campaignId && s.paused_campaigns.some((c) => c.by_guard_rails) && (
        <Alert variant="destructive">
          <AlertCircleIcon className="size-4" />
          <AlertTitle>The guard rails paused {s.paused_campaigns.filter((c) => c.by_guard_rails).length === 1 ? "a campaign" : "campaigns"}</AlertTitle>
          <AlertDescription>
            {s.paused_campaigns.filter((c) => c.by_guard_rails).map((c) => (
              <Link key={c.id} to={`/campaigndetails?id=${encodeURIComponent(c.id)}/bot`} className="mr-3 font-medium text-primary underline underline-offset-2">{c.name}</Link>
            ))}
            Resume each one on its Bot tab after you checked it.
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

const num = (v: string): number | null => (v.trim() === "" ? null : Number(v));

function SettingsForm({ s, onSave, saving, credits }: { s: AssistSettings; onSave: (p: AssistSettingsPatch) => void; saving: boolean; credits?: boolean }) {
  const [f, setF] = useState({
    sample_percent: String(s.sample_percent), bad_marks_to_pause: String(s.bad_marks_to_pause),
    daily_call_budget: s.daily_call_budget === null ? "" : String(s.daily_call_budget), daily_token_budget: s.daily_token_budget === null ? "" : String(s.daily_token_budget),
    spike_auto_sends_per_hour: s.spike_auto_sends_per_hour === null ? "" : String(s.spike_auto_sends_per_hour),
    stop_rate_percent: s.stop_rate_percent === null ? "" : String(s.stop_rate_percent), audit_failure_percent: s.audit_failure_percent === null ? "" : String(s.audit_failure_percent),
  });
  useEffect(() => {
    setF({
      sample_percent: String(s.sample_percent), bad_marks_to_pause: String(s.bad_marks_to_pause),
      daily_call_budget: s.daily_call_budget === null ? "" : String(s.daily_call_budget), daily_token_budget: s.daily_token_budget === null ? "" : String(s.daily_token_budget),
      spike_auto_sends_per_hour: s.spike_auto_sends_per_hour === null ? "" : String(s.spike_auto_sends_per_hour),
      stop_rate_percent: s.stop_rate_percent === null ? "" : String(s.stop_rate_percent), audit_failure_percent: s.audit_failure_percent === null ? "" : String(s.audit_failure_percent),
    });
  }, [s]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const submit = () =>
    onSave({
      sample_percent: Number(f.sample_percent), bad_marks_to_pause: Number(f.bad_marks_to_pause),
      daily_call_budget: num(f.daily_call_budget), daily_token_budget: num(f.daily_token_budget),
      spike_auto_sends_per_hour: num(f.spike_auto_sends_per_hour), stop_rate_percent: num(f.stop_rate_percent), audit_failure_percent: num(f.audit_failure_percent),
    });
  const field = (id: keyof typeof f, label: string, help: string, placeholder?: string) => (
    <FieldBlock label={label} htmlFor={`assist-${id}`} help={help}>
      <Input id={`assist-${id}`} inputMode="numeric" className="max-w-40" value={f[id]} placeholder={placeholder} onChange={set(id)} />
    </FieldBlock>
  );
  return (
    <div className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-2">
        {field("sample_percent", "Replies to review", "Share of automatic replies that is also copied into the sampled list for you to mark. Replies that quote a price are always copied. 0 to 100.")}
        {field("bad_marks_to_pause", "Bad marks that pause Assist", "Marked bad within 7 days, per campaign. Assist pauses for that campaign and you are told. 1 to 20.")}
        {field("daily_call_budget", credits ? "Daily safety limit: model calls" : "Daily model calls", "Calls for bot replies per day for the whole workspace. Empty uses the platform default.", "default")}
        {field("daily_token_budget", credits ? "Daily safety limit: tokens" : "Daily tokens", "Tokens read and written per day. Empty uses the platform default.", "default")}
        {field("spike_auto_sends_per_hour", "Pause when automatic replies per hour reach", "Per campaign, and far above its usual pace. Empty uses the default.", "default")}
        {field("stop_rate_percent", "Pause when stop requests reach (percent)", "Share of the bot's messages in 24 hours answered with a stop or a complaint. Empty uses the default.", "default")}
        {field("audit_failure_percent", "Pause when failed checks reach (percent)", "Share of recent drafts that failed the safety checks. Empty uses the default.", "default")}
      </div>
      <Button disabled={saving} onClick={submit}>Save settings</Button>
    </div>
  );
}

export function AssistPanel({ campaignId, canManage, canMark: _canMark }: { campaignId: string | null; canManage: boolean; canMark: boolean }) {
  const status = useAutonomyStatus(campaignId);
  const events = useAutonomyEvents(campaignId);
  const actions = useAutonomyActions();
  const credits = useEnforcedCredits(); // null unless AI credits are enforced: then the credits lead and the daily model limits are safety limits

  if (status.isPending) return <Skeleton className="h-72 w-full" />;
  if (status.isError || !status.data) {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>We could not load the Assist status</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">Your settings are safe. Try again.<Button variant="outline" size="sm" onClick={() => status.refetch()}>Retry</Button></AlertDescription>
      </Alert>
    );
  }
  const s = status.data.status;
  const b = s.budget;
  const resets = new Date(b.resets_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const budgetText = b.state === "ok" ? `Resets at ${resets}.` : b.state === "exhausted" ? `${credits ? "Daily safety limit reached. " : "Used up. "}Replies are drafts only until ${resets}.` : `${credits ? "Far over the daily safety limit" : "Far over budget"}. New replies go to a person until ${resets}.`;
  return (
    <div className="space-y-6">
      <Section title="Assist" description="Assist sends only short, low-risk answers backed by your shareable knowledge. Everything else waits for you. Choose it under Safety.">
        <AssistStatusBlock s={s} canResume={canManage} onResume={(id) => actions.resume.mutate(id)} resuming={actions.resume.isPending} campaignId={campaignId} />
      </Section>

      <Section title="Today" description={`${credits ? "Daily safety limits" : "Limits"} reset at midnight UTC. A reply that would go over a limit stays a draft for you to approve.`}>
        {credits && (
          <div className="space-y-2">
            <CreditsMeter variant="block" />
            <p className="text-xs text-muted-foreground">Bot replies use your AI credits. The model limits below are daily safety limits on top of that.</p>
          </div>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <Meter label="Automatic replies, workspace" used={s.caps.auto_sends.workspace.used} limit={s.caps.auto_sends.workspace.limit} />
          {s.caps.auto_sends.campaign && <Meter label="Automatic replies, this campaign" used={s.caps.auto_sends.campaign.used} limit={s.caps.auto_sends.campaign.limit} />}
          <Meter label="New conversations, workspace" used={s.caps.new_conversations.workspace.used} limit={s.caps.new_conversations.workspace.limit} />
          {s.caps.new_conversations.campaign && <Meter label="New conversations, this campaign" used={s.caps.new_conversations.campaign.used} limit={s.caps.new_conversations.campaign.limit} />}
          <Meter label={credits ? "Safety limit: model calls" : "Model calls"} used={b.usage.calls} limit={b.limits.dailyCalls} note={budgetText} />
          <Meter label={credits ? "Safety limit: model tokens" : "Model tokens"} used={b.usage.tokensIn + b.usage.tokensOut} limit={b.limits.dailyTokens} note={`${compact(b.usage.tokensIn + b.usage.tokensOut)} used today.`} />
        </div>
      </Section>

      <Section
        title="Sampled replies"
        description={`${s.sampling.percent} percent of automatic replies are copied into a list for you to mark good or bad.`}
        aside={<Button asChild variant="outline" size="sm"><Link to={`/bot/review?tab=sampled${campaignId ? `&campaign=${encodeURIComponent(campaignId)}` : ""}`}>Open the sampled list{s.sampling.pending > 0 ? ` (${s.sampling.pending})` : ""}</Link></Button>}
      >
        {s.sampling.bad_in_window !== null ? (
          <p className="text-sm">
            {s.sampling.bad_in_window} marked bad in the last {s.sampling.window_days} days. At {s.sampling.bad_limit} Assist pauses for this campaign.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">Bad marks are counted per campaign. At {s.sampling.bad_limit} in {s.sampling.window_days} days Assist pauses for that campaign.</p>
        )}
      </Section>

      {!campaignId && canManage && (
        <Section title="Assist settings" description="For the whole workspace. Owners and admins can change them.">
          <SettingsForm s={s.settings} saving={actions.saveSettings.isPending} onSave={(p) => actions.saveSettings.mutate(p)} credits={!!credits} />
        </Section>
      )}

      <Section title="What the guard rails did">
        {events.isPending ? <Skeleton className="h-16 w-full" /> : (events.data?.items.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing yet. Automatic sends, pauses and budget notices will be listed here.</p>
        ) : (
          <ul className="divide-y text-sm">
            {events.data!.items.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span>{describeEvent(e)}</span>
                <span className="text-xs text-muted-foreground">{timeAgo(e.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
