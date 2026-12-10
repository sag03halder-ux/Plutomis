"use client";

import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRight, Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Change, SetupDiff, SetupSummary } from "@/lib/api/agent-api";
import { Card, Chip, clip, formatDays } from "@/components/agent/cards/shared";
import { cn } from "@/lib/utils";

const onOff = (v: boolean) => (v ? "on" : "off");

export function SetupSummaryCard({ setup }: { setup: SetupSummary }) {
  const shown = setup.keywords.slice(0, 24);
  return (
    <Card title="Your Content Automation setup">
      <div className="space-y-3 px-4 py-3 text-sm">
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">Keywords ({setup.keywords.length})</p>
          {setup.keywords.length === 0 ? (
            <p className="text-xs text-muted-foreground">None yet.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {shown.map((k) => <Chip key={k}>{k}</Chip>)}
              {setup.keywords.length > shown.length && <span className="self-center text-xs text-muted-foreground">+{setup.keywords.length - shown.length} more</span>}
            </div>
          )}
        </div>
        {(setup.icp.summary || setup.icp.titles.length > 0) && (
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">Who you want to reach</p>
            {setup.icp.summary && <p className="leading-relaxed">{setup.icp.summary}</p>}
            {(setup.icp.titles.length > 0 || setup.icp.industries.length > 0) && (
              <div className="flex flex-wrap gap-1.5">{[...setup.icp.titles, ...setup.icp.industries].slice(0, 12).map((x) => <Chip key={x}>{x}</Chip>)}</div>
            )}
          </div>
        )}
        <dl className="grid gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Runs</dt><dd>{formatDays(setup.schedule.days)}, {setup.schedule.from} to {setup.schedule.to}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Timezone</dt><dd>{setup.schedule.timezone}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Comments per day</dt><dd>{setup.daily_comment_limit}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Ends</dt><dd>{setup.run_until ?? "No end date"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Trends</dt><dd>{onOff(setup.engines.trends)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Auto comments</dt><dd>{onOff(setup.engines.engagement)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Voice</dt><dd className="capitalize">{setup.voice.tone}{setup.voice.audience ? `, for ${clip(setup.voice.audience, 28)}` : ""}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Voice on comments</dt><dd>{onOff(setup.comments_use_voice)}</dd></div>
        </dl>
        {setup.monitor?.last_error && !setup.monitor.last_error.startsWith("below min_item_count") && (
          <p className="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400"><AlertTriangle className="mt-0.5 size-3 shrink-0" />Last trend scan failed: {clip(setup.monitor.last_error, 160)}</p>
        )}
        {!setup.saved && <p className="text-xs text-muted-foreground">Nothing saved yet. This is what your existing engines use.</p>}
      </div>
      <div className="border-t px-4 py-2.5">
        <Link to="/content-automation" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">Edit in Content settings <ArrowRight className="size-3" /></Link>
      </div>
    </Card>
  );
}

function ChangeLine({ label, change, format = String }: { label: string; change: Change<any>; format?: (v: any) => string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-muted-foreground line-through">{format(change.from)}</span>
      <ArrowRight className="size-3 self-center text-muted-foreground" />
      <span className="font-medium">{format(change.to)}</span>
    </div>
  );
}

const list = (v: string[]) => (v.length ? v.join(", ") : "none");
const VOICE_LABELS: Record<string, string> = { voice_prompt: "Voice", voice_tone: "Tone", voice_audience: "Writing for", forbidden_words: "Avoid", post_style: "Post style", post_format: "Post format" };

/** The honest before/after of a proposal. */
export function DiffView({ diff }: { diff: SetupDiff }) {
  return (
    <div className="space-y-3">
      {diff.keywords && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">Keywords</p>
          <div className="flex flex-wrap gap-1.5">
            {diff.keywords.added.map((k) => <Chip key={"a" + k} tone="add">+ {k}</Chip>)}
            {diff.keywords.removed.map((k) => <Chip key={"r" + k} tone="remove">{k}</Chip>)}
          </div>
        </div>
      )}
      {diff.icp?.summary && <ChangeLine label="ICP" change={diff.icp.summary as Change<string>} format={(v) => (v ? clip(String(v), 90) : "empty")} />}
      {diff.icp?.titles && <ChangeLine label="Job titles" change={diff.icp.titles as Change<string[]>} format={list} />}
      {diff.icp?.industries && <ChangeLine label="Industries" change={diff.icp.industries as Change<string[]>} format={list} />}
      {diff.schedule?.days && <ChangeLine label="Days" change={diff.schedule.days as Change<number[]>} format={(v: number[]) => formatDays(v)} />}
      {diff.schedule?.from && <ChangeLine label="From" change={diff.schedule.from as Change<string>} />}
      {diff.schedule?.to && <ChangeLine label="Until" change={diff.schedule.to as Change<string>} />}
      {diff.schedule?.timezone && <ChangeLine label="Timezone" change={diff.schedule.timezone as Change<string>} />}
      {diff.daily_comment_limit && <ChangeLine label="Comments per day" change={diff.daily_comment_limit} />}
      {diff.run_until && <ChangeLine label="Ends" change={diff.run_until} format={(v) => v ?? "no end date"} />}
      {diff.comments_use_voice && <ChangeLine label="Voice on comments" change={diff.comments_use_voice} format={onOff} />}
      {diff.engines?.trends && <ChangeLine label="Trends" change={diff.engines.trends} format={onOff} />}
      {diff.engines?.engagement && <ChangeLine label="Auto comments" change={diff.engines.engagement} format={onOff} />}
      {diff.engines?.engagement?.to && (
        <p className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" /> Comments are posted automatically within your hours and daily limit. There is no approval step.
        </p>
      )}
      {diff.voice && Object.entries(diff.voice).map(([k, c]) => <ChangeLine key={k} label={VOICE_LABELS[k] ?? k} change={c} format={(v) => (v ? clip(String(v), 80) : "empty")} />)}
    </div>
  );
}

export type ProposalStatus = "pending" | "applying" | "applied" | "dismissed" | "stale" | "handled";

export function ProposalCard({
  diff, reason, status, onApply, onDismiss,
}: {
  diff: SetupDiff; reason: string | null; status: ProposalStatus;
  onApply: () => void; onDismiss: () => void;
}) {
  const busy = status === "applying";
  const final = status === "applied" || status === "dismissed" || status === "stale" || status === "handled";
  return (
    <Card className={cn(status === "applied" && "border-emerald-500/40", status === "stale" && "border-amber-500/40")}>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <p className="text-xs font-medium text-muted-foreground">Proposed change to your setup</p>
        {status === "applied" && <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"><Check className="size-3.5" /> Applied</span>}
        {status === "dismissed" && <span className="text-xs text-muted-foreground">Dismissed</span>}
        {status === "stale" && <span className="text-xs font-medium text-amber-700 dark:text-amber-300">Out of date</span>}
        {status === "handled" && <span className="text-xs text-muted-foreground">Already handled</span>}
        {(status === "pending" || status === "applying") && <span className="text-xs text-muted-foreground">Nothing changes until you apply it</span>}
      </div>
      <div className="space-y-3 px-4 py-3">
        {reason && <p className="text-sm leading-relaxed">{reason}</p>}
        <DiffView diff={diff} />
        {status === "stale" && <p className="text-xs text-amber-800 dark:text-amber-300">Your setup changed after I prepared this, so nothing was applied. Ask me again and I will work from the current setup.</p>}
      </div>
      {!final && (
        <div className="flex items-center justify-end gap-2 border-t px-4 py-2.5">
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}>Dismiss</Button>
          <Button size="sm" disabled={busy} onClick={onApply}>
            {busy ? <Loader2 className="animate-spin" /> : <Check />} Apply changes
          </Button>
        </div>
      )}
    </Card>
  );
}
