"use client";

/**
 * One trend in the list. The content area is a real <button> that opens the
 * detail sheet; Write post and the overflow menu are its siblings. (Radix menus
 * make the page pointer-events:none while open, which sends the trailing click
 * to the nearest common ancestor and would otherwise open the sheet as well.)
 */

import { formatDistanceToNow } from "date-fns";
import { ExternalLink, Loader2, MoreHorizontal, PenLine, X } from "lucide-react";
import type { TrendingTopic } from "@/lib/api/trends-api";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  SCORE_STYLES,
  SENTIMENT_STYLES,
  matchedKeywordsOf,
  scoreTier,
  trendName,
} from "@/components/trends/trend-utils";

/**
 * How strongly a trend is trending, in words (Strong, Good, Weak). The 0 to 100 score behind it is only in the tooltip: a bare "86 SIGNAL" meant
 * nothing to people. The tiers are the ones the list already sorts and colours by (scoreTier).
 */
export function signalTitle(score: number | null): string {
  return score == null ? "No signal score yet" : `Signal score ${score} of 100: how strongly this is trending`;
}

export function SignalBadge({ score, className }: { score: number | null; className?: string }) {
  const tier = scoreTier(score);
  return (
    <span
      title={signalTitle(score)}
      aria-label={`${SCORE_STYLES[tier].label} signal`}
      className={cn(
        "flex h-12 w-14 shrink-0 flex-col items-center justify-center rounded-xl ring-1 ring-inset",
        SCORE_STYLES[tier].box,
        className,
      )}
    >
      <span className="text-xs font-semibold leading-none">{SCORE_STYLES[tier].label}</span>
    </span>
  );
}

export function TrendRow({
  topic,
  creating,
  onOpen,
  onCreate,
  onDismiss,
  onOpenPage,
}: {
  topic: TrendingTopic;
  creating: boolean;
  onOpen: (t: TrendingTopic) => void;
  onCreate: (t: TrendingTopic) => void;
  onDismiss: (t: TrendingTopic) => void;
  onOpenPage: (t: TrendingTopic) => void;
}) {
  const kws = matchedKeywordsOf(topic);
  const sentiment = topic.ai_sentiment ? SENTIMENT_STYLES[topic.ai_sentiment] : undefined;
  const detected = topic.ai_analyzed_at ?? topic.created_at;

  return (
    <div
      className={cn(
        "flex flex-col rounded-xl border bg-card transition-colors sm:flex-row sm:items-stretch",
        "hover:border-foreground/20 hover:bg-muted/30",
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(topic)}
        className="flex min-w-0 flex-1 items-start gap-4 rounded-t-xl p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:rounded-l-xl sm:rounded-tr-none sm:pr-2"
      >
        <SignalBadge score={topic.ai_signal_score} />
        <span className="min-w-0 flex-1 space-y-1.5">
          <span className="line-clamp-2 block text-sm font-semibold leading-snug">{trendName(topic)}</span>
          {topic.ai_summary && (
            <span className="line-clamp-2 block text-sm leading-relaxed text-muted-foreground">
              {topic.ai_summary}
            </span>
          )}
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground">
            {sentiment && (
              <span className="inline-flex items-center gap-1.5">
                <span className={cn("size-1.5 rounded-full", sentiment.dot)} />
                {sentiment.label}
              </span>
            )}
            {topic.cross_source_count > 1 && <span>{topic.cross_source_count} sources</span>}
            {kws.slice(0, 3).map((k) => (
              <span key={k} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px]">
                {k}
              </span>
            ))}
            {kws.length > 3 && <span className="text-[11px]">+{kws.length - 3}</span>}
            <span>{formatDistanceToNow(new Date(detected), { addSuffix: true })}</span>
          </span>
        </span>
      </button>

      <div className="flex shrink-0 items-start justify-end gap-1.5 px-4 pb-3 sm:p-4 sm:pl-2">
        <Button size="sm" onClick={() => onCreate(topic)} disabled={creating}>
          {creating ? <Loader2 className="animate-spin" /> : <PenLine />}
          Write post
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8" aria-label="More actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onSelect={() => onOpen(topic)}>
              <ExternalLink className="size-4" /> View details
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onOpenPage(topic)}>
              <ExternalLink className="size-4" /> Open full page
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => onDismiss(topic)}
              className="text-red-600 focus:text-red-600 dark:text-red-400"
            >
              <X className="size-4" /> Dismiss
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
