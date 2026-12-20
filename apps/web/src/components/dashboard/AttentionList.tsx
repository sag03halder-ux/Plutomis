"use client";

import { useCopilotOptional } from "@/components/copilot/CopilotProvider";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangleIcon,
  BrainIcon,
  CalendarCheckIcon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  LightbulbIcon,
  SparklesIcon,
  ListChecksIcon,
  MessageSquareReplyIcon,
  PlugZapIcon,
  TimerOffIcon,
  UserRoundCheckIcon,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CountChip, EmptyState, SectionCard, toneSurface, type Tone } from "@/components/ds";
import { useShortcuts } from "@/lib/shortcuts";
import { NEEDS_YOU_VISIBLE, visibleAttention } from "@/lib/dashboard-model";
import type { AttentionItem, AttentionResponse } from "@/lib/api/dashboard-api";
import { cn } from "@/lib/utils";

const KIND_ICON: Record<AttentionItem["kind"], LucideIcon> = {
  connection_problem: PlugZapIcon,
  campaign_cannot_send: AlertTriangleIcon,
  handoffs_open: UserRoundCheckIcon,
  replies_waiting: MessageSquareReplyIcon,
  drafts_pending: ClipboardCheckIcon,
  bookings_attention: CalendarCheckIcon,
  bookings_outcome: CalendarCheckIcon,
  campaign_stalled: TimerOffIcon,
  brain_check_high: BrainIcon,
  copilot_alert: SparklesIcon,
  playbook_actions_waiting: ListChecksIcon,
  learning_proposals: LightbulbIcon,
};
const SEVERITY_TONE: Record<AttentionItem["severity"], Tone> = { danger: "danger", warning: "warning", info: "info" };
const SEVERITY_WORD: Record<AttentionItem["severity"], string> = { danger: "Broken", warning: "Needs you", info: "For your information" };

const KIND_NAME: Record<AttentionItem["kind"], string> = {
  connection_problem: "LinkedIn connections",
  campaign_cannot_send: "campaign checks",
  handoffs_open: "bot handoffs",
  replies_waiting: "replies",
  drafts_pending: "drafted replies",
  bookings_attention: "meetings",
  bookings_outcome: "meeting outcomes",
  campaign_stalled: "stalled campaigns",
  brain_check_high: "Brain check findings",
  copilot_alert: "alerts",
  playbook_actions_waiting: "suggested next steps",
  learning_proposals: "suggested improvements",
};

/**
 * The ranked "Needs you" list: at most five rows (then View all), each one sentence with the reason and one button that
 * goes straight to the place that fixes it. J and K move between the buttons. A check that could not run is named, so a
 * failed load is never read as "nothing needs you".
 */
export function AttentionList({ data, loading, error, onRetry }: { data?: AttentionResponse; loading: boolean; error: boolean; onRetry: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  // J / K step through the row buttons; Enter on a focused button follows its link.
  const step = (dir: 1 | -1) => {
    const buttons = Array.from(list.current?.querySelectorAll<HTMLElement>("[data-attention-action]") ?? []);
    if (buttons.length === 0) return;
    const at = buttons.findIndex((b) => b === document.activeElement);
    buttons[Math.min(Math.max(at + dir, 0), buttons.length - 1)]?.focus();
  };
  useShortcuts([
    { keys: "j", handler: () => step(1), enabled: !!data?.items.length },
    { keys: "k", handler: () => step(-1), enabled: !!data?.items.length },
  ]);

  const items = data?.items ?? [];
  const { shown, hidden } = visibleAttention(items, expanded);
  // plans, changes Pluto prepared, next actions from meetings and bot drafts wait in one inbox
  const inbox = useCopilotOptional()?.approvals;

  return (
    <SectionCard
      actions={inbox && !inbox.read_only && inbox.total > 0 ? <Link to="/copilot?tab=approvals" className="text-sm font-medium text-primary hover:underline" data-testid="approvals-link">Approval inbox ({inbox.total})</Link> : undefined}
      title={
        <span className="inline-flex items-center gap-2">
          Needs you
          {data && data.total > 0 && <CountChip>{data.total}</CountChip>}
        </span>
      }
    >
      {loading ? (
        <ul aria-busy="true" aria-label="Needs you is loading" className="divide-y">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center gap-3 py-3">
              <Skeleton className="size-8 rounded-md" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
              <Skeleton className="h-8 w-24" />
            </li>
          ))}
        </ul>
      ) : error ? (
        <EmptyState variant="error" title="Could not check what needs you" description="This is not an empty list: the check itself failed." action={{ label: "Retry", onClick: onRetry }} className="border-0 p-4 md:p-6" />
      ) : data && !data.actionable ? (
        <p className="py-2 text-sm text-muted-foreground">Your role can look at campaigns and people but has nothing to act on here.</p>
      ) : items.length === 0 ? (
        <div className="flex items-start gap-3 py-1">
          <CheckCircle2Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-success" />
          <div>
            <p className="text-sm font-medium">Nothing needs you right now</p>
            <p className="text-sm text-muted-foreground">No replies, drafts, meetings or broken campaigns are waiting.</p>
          </div>
        </div>
      ) : (
        <ul ref={list} className="divide-y">
          {shown.map((item) => {
            const Icon = KIND_ICON[item.kind];
            const tone = SEVERITY_TONE[item.severity];
            return (
              <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
                <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-md", toneSurface[tone])}>
                  <Icon aria-hidden className="size-4" />
                  <span className="sr-only">{SEVERITY_WORD[item.severity]}: </span>
                </span>
                <div className="min-w-0 flex-[1_1_16rem]">
                  <p className="text-sm font-medium">{item.title}</p>
                  {item.detail && <p className="text-sm text-muted-foreground">{item.detail}</p>}
                </div>
                <Button asChild size="sm" variant={item.severity === "danger" ? "default" : "outline"}>
                  <Link to={item.action.href} data-attention-action>
                    {item.action.label}
                  </Link>
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {!loading && !error && hidden > 0 && (
        <Button variant="link" size="sm" className="mt-2 h-auto p-0" onClick={() => setExpanded(true)}>
          View all {data!.total}
        </Button>
      )}
      {!loading && !error && expanded && items.length > NEEDS_YOU_VISIBLE && (
        <Button variant="link" size="sm" className="mt-2 h-auto p-0" onClick={() => setExpanded(false)}>
          Show fewer
        </Button>
      )}
      {!loading && !error && data && data.total > items.length && (
        <p className="mt-2 text-xs text-muted-foreground">Showing the {items.length} most urgent of {data.total}.</p>
      )}
      {!loading && !error && data && data.failed.length > 0 && (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-fg">
          <span>Some checks could not run ({data.failed.map((k) => KIND_NAME[k]).join(", ")}), so this list may be incomplete.</span>
          <button type="button" onClick={onRetry} className="font-medium underline underline-offset-2">
            Retry
          </button>
        </div>
      )}
    </SectionCard>
  );
}
