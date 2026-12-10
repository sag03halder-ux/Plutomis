"use client";

/**
 * Everything the AI found about one trend, with the action that matters
 * (Write post) pinned in the footer. Replaces the old LinkedIn-agnostic
 * "Generate LinkedIn Post" modal that nothing on the page ever opened.
 */

import { formatDistanceToNow } from "date-fns";
import { ArrowUpRight, Lightbulb, Loader2, PenLine, X } from "lucide-react";
import type { TrendingTopic } from "@/lib/api/trends-api";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useEnforcedCredits } from "@/hooks/useAiCredits";
import { cn } from "@/lib/utils";
import { SignalBadge } from "@/components/trends/TrendRow";
import {
  SENTIMENT_STYLES,
  entitiesOf,
  matchedKeywordsOf,
  sourcesOf,
  trendName,
} from "@/components/trends/trend-utils";

function Chips({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {items.slice(0, 12).map((i) => (
          <span key={i} className="rounded-md bg-muted px-2 py-0.5 text-xs">
            {i}
          </span>
        ))}
      </div>
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function TrendDetailSheet({
  topic,
  creating,
  open,
  onOpenChange,
  onCreate,
  onDismiss,
  onOpenPage,
}: {
  topic: TrendingTopic | null;
  creating: boolean;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreate: (t: TrendingTopic) => void;
  onDismiss: (t: TrendingTopic) => void;
  onOpenPage: (t: TrendingTopic) => void;
}) {
  const credits = !!useEnforcedCredits(); // AI credits enforced: a draft uses credits (and still counts toward the daily draft limit)
  if (!topic) return null;
  const sentiment = topic.ai_sentiment ? SENTIMENT_STYLES[topic.ai_sentiment] : undefined;
  const entities = entitiesOf(topic);
  const kws = matchedKeywordsOf(topic);
  const sources = sourcesOf(topic);
  const detected = topic.ai_analyzed_at ?? topic.created_at;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="space-y-3 border-b px-6 py-5 pr-12 text-left">
          <div className="flex items-start gap-4">
            <SignalBadge score={topic.ai_signal_score} />
            <div className="min-w-0 space-y-1">
              <SheetTitle className="text-base leading-snug">{trendName(topic)}</SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                {sentiment && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn("size-1.5 rounded-full", sentiment.dot)} />
                    {sentiment.label}
                  </span>
                )}
                {topic.cross_source_count > 1 && <span>{topic.cross_source_count} sources agree</span>}
                <span>Detected {formatDistanceToNow(new Date(detected), { addSuffix: true })}</span>
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {topic.ai_summary && (
            <p className="text-sm leading-relaxed whitespace-pre-line">{topic.ai_summary}</p>
          )}

          {topic.ai_why_trending && (
            <div className="rounded-xl border bg-muted/40 p-4">
              <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Lightbulb className="size-3.5" /> Why it&apos;s trending
              </p>
              <p className="text-sm leading-relaxed">{topic.ai_why_trending}</p>
            </div>
          )}

          <Chips label="Matched your keywords" items={kws} />
          <Chips label="Companies" items={entities.companies} />
          <Chips label="People" items={entities.people} />
          <Chips label="Products" items={entities.products} />

          {sources.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Sources</p>
              <ul className="divide-y rounded-xl border text-sm">
                {sources.slice(0, 8).map((s) => (
                  <li key={s.url}>
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-muted/40"
                    >
                      <span className="min-w-0 truncate">{hostOf(s.url!)}</span>
                      <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="space-y-2 border-t bg-background px-6 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Button variant="dangerGhost" size="sm" onClick={() => onDismiss(topic)}>
                <X /> Dismiss
              </Button>
              <Button variant="ghost" size="sm" onClick={() => onOpenPage(topic)}>
                Full page <ArrowUpRight />
              </Button>
            </div>
            <Button onClick={() => onCreate(topic)} disabled={creating}>
              {creating ? <Loader2 className="animate-spin" /> : <PenLine />}
              Write post from this trend
            </Button>
          </div>
          <p className="text-right text-[11px] text-muted-foreground">
            Writes a draft and sends it to Posts for review. {credits ? "Uses a few AI credits and counts toward today's limit on AI drafts." : "Uses 1 AI generation from today's quota."}
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}
