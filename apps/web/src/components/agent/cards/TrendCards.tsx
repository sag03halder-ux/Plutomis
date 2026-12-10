"use client";

import { safeExternalUrl } from "@/lib/safe-link";
import { Link } from "react-router-dom";
import { ArrowUpRight, Lightbulb, PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TrendDetail, TrendItem } from "@/lib/api/agent-api";
import { Card, Chip, Sentiment, SignalChip, clip } from "@/components/agent/cards/shared";

export function TrendListCard({ trends, onAsk, disabled }: { trends: TrendItem[]; onAsk: (text: string) => void; disabled: boolean }) {
  if (trends.length === 0) {
    return <Card><p className="px-4 py-3 text-sm text-muted-foreground">No active trends right now.</p></Card>;
  }
  return (
    <Card title={`${trends.length} trend${trends.length === 1 ? "" : "s"}, strongest first`}>
      <ul className="divide-y">
        {trends.map((t) => (
          <li key={t.id} className="flex items-start gap-3 px-4 py-3">
            <SignalChip score={t.signal} />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-medium leading-snug">{t.name}</p>
              {t.summary && <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{t.summary}</p>}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                <Sentiment value={t.sentiment} />
                {t.sources > 1 && <span className="text-xs text-muted-foreground">{t.sources} sources</span>}
                {t.keywords.slice(0, 3).map((k) => <Chip key={k}>{k}</Chip>)}
              </div>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAsk(`Write a post from the trend "${t.name}"`)}>
                <PenLine /> Write a post
              </Button>
              <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onAsk(`Tell me more about the trend "${t.name}"`)}>
                Tell me more
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

export function TrendDetailCard({ trend, onAsk, disabled }: { trend: TrendDetail; onAsk: (text: string) => void; disabled: boolean }) {
  const entities = [
    ["Companies", trend.entities.companies],
    ["People", trend.entities.people],
    ["Products", trend.entities.products],
  ] as const;
  return (
    <Card>
      <div className="flex items-start gap-3 px-4 py-3">
        <SignalChip score={trend.signal} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-semibold leading-snug">{trend.name}</p>
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            <Sentiment value={trend.sentiment} />
            {trend.sources > 1 && <span>{trend.sources} sources agree</span>}
          </div>
        </div>
      </div>
      <div className="space-y-3 border-t px-4 py-3 text-sm">
        {trend.summary && <p className="leading-relaxed">{trend.summary}</p>}
        {trend.why_trending && (
          <div className="rounded-lg bg-muted/50 p-3">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Lightbulb className="size-3.5" /> Why it is trending</p>
            <p className="text-sm leading-relaxed">{trend.why_trending}</p>
          </div>
        )}
        {entities.filter(([, list]) => list.length > 0).map(([label, list]) => (
          <div key={label} className="space-y-1">
            <p className="text-xs text-muted-foreground">{label}</p>
            <div className="flex flex-wrap gap-1.5">{list.slice(0, 10).map((x) => <Chip key={x}>{x}</Chip>)}</div>
          </div>
        ))}
        {trend.source_urls.length > 0 && (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {trend.source_urls.filter((u) => safeExternalUrl(u)).slice(0, 4).map((u) => (
              <a key={u} href={u} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                {clip(hostOf(u), 28)} <ArrowUpRight className="size-3" />
              </a>
            ))}
          </div>
        )}
        {trend.posts_from_this_trend.length > 0 && (
          <p className="text-xs text-muted-foreground">{trend.posts_from_this_trend.length} post{trend.posts_from_this_trend.length === 1 ? "" : "s"} already made from this trend.</p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5">
        <Link to={`/trends/topics/${trend.id}`} className="text-xs text-primary hover:underline">Open the full page</Link>
        <Button size="sm" disabled={disabled} onClick={() => onAsk(`Write a post from the trend "${trend.name}"`)}>
          <PenLine /> Write a post
        </Button>
      </div>
    </Card>
  );
}
