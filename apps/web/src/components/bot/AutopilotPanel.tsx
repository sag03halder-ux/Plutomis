"use client";

/**
 * Autopilot within limits (phase B4), for the workspace Bot page and a campaign's Bot tab: whether it runs and, when it does not, the first thing
 * missing; what it does by itself (the 6.2 matrix); the bookings of the day and the hourly limit; the confidence bar (raised for 24 hours after a
 * warning sign); the kill switches (the campaign pause and, on the workspace page, each LinkedIn account) with the count of cancelled messages;
 * the sampled list; and the graduation report with sample sizes. Plain words, no em dashes; works at 375px.
 */
import { Link } from "react-router-dom";
import { AlertCircleIcon, CircleCheckIcon, LockIcon, ShieldAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import BotPauseControl from "@/components/campaigns/BotPauseControl";
import { useAutonomyActions, useAutonomyMatrix, useAutonomyStatus, useGraduation } from "@/hooks/useBotAutonomy";
import type { AutopilotStatus, GraduationCriterion, GraduationReport, MatrixRow } from "@/lib/api/bot-api";
import { criterionValue, formatCount, shareOf, toneOf } from "@/lib/bot-autonomy";
import { cn } from "@/lib/utils";
import { Section } from "./BotBits";

const CELL_LABEL: Record<string, string> = {
  auto: "By itself",
  approval: "You approve",
  off: "Off",
  human: "You do it",
  auto_max_1: "By itself, at most once",
  auto_round_1: "Round 1 by itself, then you",
  auto_inside_caps: "By itself inside your limits",
  auto_if_allow_listed: "By itself if on your list",
  auto_after_first: "By itself after the first reply",
};

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const share = shareOf(used, limit);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">{formatCount(used)} of {formatCount(limit)}</span>
      </div>
      <Progress value={share * 100} className={cn("h-2", toneOf(share) === "full" ? "[&>div]:bg-destructive" : toneOf(share) === "warn" ? "[&>div]:bg-amber-500" : "")} aria-label={`${label}: ${used} of ${limit}`} />
    </div>
  );
}

/** One sentence for the top of the panel: runs, or the first thing that keeps it from running. */
export function autopilotLine(a: AutopilotStatus): { text: string; running: boolean } {
  if (a.running) return { text: "Autopilot is on. The bot replies and books by itself inside your limits, and hands everything else to you.", running: true };
  return { text: a.first_missing ?? "Autopilot is not running.", running: false };
}

function MatrixList({ rows }: { rows: MatrixRow[] }) {
  return (
    <ul className="divide-y rounded-lg border text-sm" aria-label="What each level does by itself">
      {rows.map((r) => (
        <li key={r.row} className="grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <span className="min-w-0">{r.label}</span>
          <span className="flex flex-wrap gap-1.5">
            <Badge variant="outline" className="font-normal">Suggest: {CELL_LABEL[r.suggest] ?? r.suggest}</Badge>
            <Badge variant="outline" className="font-normal">Assist: {CELL_LABEL[r.assist] ?? r.assist}</Badge>
            <Badge variant="secondary" className="font-normal">Autopilot: {CELL_LABEL[r.autopilot] ?? r.autopilot}</Badge>
          </span>
        </li>
      ))}
    </ul>
  );
}

function CriterionRow({ c }: { c: GraduationCriterion }) {
  const status = c.met === null ? "You judge" : c.hard_gate ? (c.met ? "Passed" : "Not passed") : c.met ? "Met" : "Not yet";
  return (
    <li className="grid gap-1 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-3">
      <div className="min-w-0">
        <p className="text-sm">
          {c.label}
          {c.hard_gate && <Badge variant="outline" className="ml-2 align-middle font-normal">Required</Badge>}
        </p>
        <p className="text-xs text-muted-foreground">
          Target: {c.target}.
          {c.denominator !== null && c.numerator !== null && ` ${formatCount(c.numerator)} of ${formatCount(c.denominator)}.`}
          {` Based on ${formatCount(c.sample)}.`}
          {c.directional && " Directional only (fewer than 20)."}
        </p>
      </div>
      <div className="flex items-center gap-2 sm:justify-end">
        {!c.hard_gate && <span className="tabular-nums text-sm font-medium">{criterionValue(c)}</span>}
        <Badge variant={c.met === false ? "outline" : c.met ? "secondary" : "outline"} className="font-normal">{status}</Badge>
      </div>
    </li>
  );
}

export function GraduationReportView({ report }: { report: GraduationReport }) {
  return (
    <div className="space-y-5">
      {report.stages.map((stage) => (
        <div key={stage.id} className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">{stage.title}</h4>
            <Badge variant={stage.ready ? "secondary" : "outline"} className="font-normal">{stage.ready ? "Numbers support it" : "Not there yet"}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">{stage.advice}</p>
          <ul className="divide-y">{stage.criteria.map((c) => <CriterionRow key={c.id} c={c} />)}</ul>
        </div>
      ))}
      {report.handoffs_by_reason.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-sm font-semibold">Why conversations went to a person</h4>
          <ul className="flex flex-wrap gap-1.5">
            {report.handoffs_by_reason.map((h) => <li key={h.reason}><Badge variant="outline" className="font-normal">{h.reason.replace(/_/g, " ")}: {h.n}</Badge></li>)}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{report.note} Last {report.window_days} days.</p>
    </div>
  );
}

export function AutopilotPanel({ campaignId, canManage }: { campaignId: string | null; canManage: boolean }) {
  const status = useAutonomyStatus(campaignId);
  const graduation = useGraduation(campaignId);
  const matrix = useAutonomyMatrix();
  const actions = useAutonomyActions();

  if (status.isPending) return <Skeleton className="h-72 w-full" />;
  if (status.isError || !status.data?.status.autopilot) {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>We could not load the Autopilot status</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">Your settings are safe. Try again.<Button variant="outline" size="sm" onClick={() => status.refetch()}>Retry</Button></AlertDescription>
      </Alert>
    );
  }
  const s = status.data.status;
  const a = s.autopilot!;
  const line = autopilotLine(a);
  const raisedUntil = a.threshold.raised_until ? new Date(a.threshold.raised_until).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : null;

  return (
    <div className="space-y-6">
      <Section title="Autopilot" description="Autopilot replies and books by itself inside your limits. Below its confidence bar it hands the conversation to you with the draft attached. Stop requests, a person taking over, pauses and your do not contact list always win.">
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3" data-testid="autopilot-line">
          {line.running ? <CircleCheckIcon className="size-5 shrink-0 text-emerald-600" aria-hidden /> : <LockIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
          <p className="min-w-0 flex-1 basis-52 text-sm">{line.text}</p>
        </div>
        {raisedUntil && (
          <Alert>
            <ShieldAlertIcon className="size-4" />
            <AlertTitle>The confidence bar is raised</AlertTitle>
            <AlertDescription>
              A warning sign was seen, so the bot needs {Math.round(a.threshold.min_confidence * 100)} percent confidence to send by itself until {raisedUntil}.
            </AlertDescription>
          </Alert>
        )}
      </Section>

      {campaignId && (
        <Section title="Stop the bot" description="Pausing stops everything for this campaign at once and cancels the replies waiting to go out. The number cancelled is shown when you pause.">
          <BotPauseControl campaignId={campaignId} />
        </Section>
      )}

      <Section title="Today" description="Limits reset at midnight UTC. A message that would go over a limit is handed to you instead of being sent.">
        <div className="grid gap-5 sm:grid-cols-2">
          <Meter label="Meetings booked by the bot, workspace" used={a.caps.bookings.workspace.used} limit={a.caps.bookings.workspace.limit} />
          {a.caps.bookings.campaign && <Meter label="Meetings booked by the bot, this campaign" used={a.caps.bookings.campaign.used} limit={a.caps.bookings.campaign.limit} />}
        </div>
        <p className="text-xs text-muted-foreground">
          At most {a.caps.messages_per_account_per_hour} bot messages per LinkedIn account per hour and {a.caps.messages_per_account_per_day} per day, always inside the account's own message limit.
        </p>
      </Section>

      {!campaignId && a.accounts.length > 0 && (
        <Section title="LinkedIn accounts" description="Pause the bot on one account: nothing is sent through it and the waiting messages are cancelled. After a LinkedIn restriction signal an account only gets drafts until you switch automatic sending back on.">
          <ul className="divide-y rounded-lg border">
            {a.accounts.map((acc) => (
              <li key={acc.account_ref} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate text-sm font-medium">{acc.account_name ?? "LinkedIn account"}</p>
                  {acc.suggest_only && <p className="text-xs text-amber-700 dark:text-amber-400">Drafts only: {acc.suggest_reason ?? "a restriction signal"}</p>}
                </div>
                {acc.suggest_only && canManage && (
                  <Button size="sm" variant="outline" disabled={actions.restoreAccount.isPending} onClick={() => actions.restoreAccount.mutate(acc.account_ref)}>Send by itself again</Button>
                )}
                <div className="flex items-center gap-2">
                  <Switch
                    id={`acc-pause-${acc.account_ref}`}
                    checked={acc.paused}
                    disabled={!canManage || actions.pauseAccount.isPending}
                    onCheckedChange={(v) => actions.pauseAccount.mutate({ accountRef: acc.account_ref, paused: v })}
                  />
                  <Label htmlFor={`acc-pause-${acc.account_ref}`} className="text-sm">Paused</Label>
                </div>
              </li>
            ))}
          </ul>
          {!canManage && <p className="text-xs text-muted-foreground">An owner or admin can pause an account.</p>}
        </Section>
      )}

      <Section
        title="Sampled replies"
        description={`Every one of the first ${a.sampling.first} messages Autopilot sends in a campaign is copied into a list for you to mark, then ${a.sampling.percent} percent, plus every message with a number, a link, a booking or a confidence just above the bar. Mark each good, edited or bad with a reason.`}
        aside={<Button asChild variant="outline" size="sm"><Link to={`/bot/review?tab=sampled${campaignId ? `&campaign=${encodeURIComponent(campaignId)}` : ""}`}>Open the sampled list{s.sampling.pending > 0 ? ` (${s.sampling.pending})` : ""}</Link></Button>}
      >
        <p className="text-sm text-muted-foreground">
          {campaignId ? `${formatCount(a.sampling.auto_sent_total)} messages sent by itself in this campaign so far. ` : ""}
          At {s.sampling.bad_limit} bad marks in {s.sampling.window_days} days automatic sending pauses for that campaign.
        </p>
      </Section>

      <Section title="Graduation report" description="The numbers behind moving up a level, with how many cases each rests on. Advice only: you decide.">
        {graduation.isPending ? <Skeleton className="h-40 w-full" /> : graduation.isError || !graduation.data ? (
          <p className="text-sm text-muted-foreground">The report could not be loaded. <Button variant="link" className="h-auto p-0" onClick={() => graduation.refetch()}>Try again</Button></p>
        ) : (
          <GraduationReportView report={graduation.data.report} />
        )}
      </Section>

      <Section title="What each level does by itself">
        {matrix.isPending ? <Skeleton className="h-40 w-full" /> : matrix.data ? <MatrixList rows={matrix.data.rows} /> : null}
        <p className="text-xs text-muted-foreground">Pricing exceptions, contracts, legal questions, anger, VIPs and anything the bot cannot source always go to a person, at every level.</p>
      </Section>
    </div>
  );
}
