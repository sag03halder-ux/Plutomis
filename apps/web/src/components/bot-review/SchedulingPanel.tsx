/**
 * The scheduling part of a review card (B3): the proposed times in the lead's time zone, the email status (an invite only ever goes to an address
 * the lead confirmed), what approving does on the server, and the tool calls behind the draft. Plain words, no new visual style.
 */
import { CalendarClockIcon, CheckCircle2Icon, MailCheckIcon, MailQuestionIcon, WrenchIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { DraftScheduling, ToolCall } from "@/lib/api/bot-api";
import { approvalEffect, emailStatusLabel, schedulingKindLabel } from "@/lib/bot-queue";
import { cn } from "@/lib/utils";

const TOOL_LABEL: Record<ToolCall["tool"], string> = {
  propose_slots: "Looked up open times",
  book_slot: "Booked the time",
  reschedule: "Moved the meeting",
  cancel: "Cancelled the meeting",
  share_link: "Shared the booking link",
};

/** "Berlin" from "Europe/Berlin", for the line under the times. */
export const zoneCity = (tz: string) => tz.split("/").pop()?.replace(/_/g, " ") ?? tz;

export function EmailStatusChip({ status, address, hint }: { status: DraftScheduling["email"]["status"]; address: string | null; hint?: boolean }) {
  const confirmed = status === "confirmed";
  const Icon = confirmed ? MailCheckIcon : MailQuestionIcon;
  return (
    <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm", confirmed ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground")} data-testid="email-status">
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="font-medium">Email: {emailStatusLabel(status)}</span>
      {address && <span className="font-mono text-xs text-foreground">{address}</span>}
      {hint && <Badge variant="outline" className="font-normal">suggested correction</Badge>}
    </p>
  );
}

export function SchedulingPanel({ scheduling }: { scheduling: DraftScheduling }) {
  const effect = approvalEffect(scheduling.action, scheduling.invite);
  const showEmail = scheduling.kind !== "reminder" && scheduling.kind !== "rebook";
  return (
    <section className="space-y-3 rounded-lg border bg-muted/30 p-3" aria-label="Scheduling details">
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <CalendarClockIcon className="size-4 text-primary" aria-hidden />
        {schedulingKindLabel(scheduling.kind)}
        {scheduling.simulated && <Badge variant="outline" className="font-normal">simulated calendar</Badge>}
      </p>
      {showEmail && <EmailStatusChip status={scheduling.email.status} address={scheduling.email.address} hint={scheduling.email.hint} />}

      {scheduling.slots.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Proposed times, {zoneCity(scheduling.timezone)} time</h4>
          <ol className="flex flex-wrap gap-2">
            {scheduling.slots.map((s, i) => (
              <li key={s.starts_at} className="rounded-md border bg-card px-2.5 py-1 text-sm tabular-nums">
                <span className="mr-1.5 text-xs text-muted-foreground">{i + 1}</span>
                {s.label}
              </li>
            ))}
          </ol>
        </div>
      )}
      {scheduling.chosen && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Chosen time, {zoneCity(scheduling.timezone)} time</h4>
          <p className="inline-flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/5 px-2.5 py-1 text-sm tabular-nums">
            <CheckCircle2Icon className="size-4 text-primary" aria-hidden />
            {scheduling.chosen.label}
          </p>
        </div>
      )}
      {effect && <p className="text-sm font-medium" data-testid="approval-effect">{effect}</p>}

      {scheduling.tool_calls.length > 0 && (
        <details className="text-sm">
          <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <WrenchIcon className="size-3.5" aria-hidden /> What the bot looked up ({scheduling.tool_calls.length})
          </summary>
          <ul className="mt-1.5 space-y-1 pl-5 text-muted-foreground">
            {scheduling.tool_calls.map((t, i) => (
              <li key={i} className="list-disc">{TOOL_LABEL[t.tool] ?? t.tool}{t.ok ? "" : " (failed)"}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
