"use client";

/**
 * Empty states for the Trends page. Each says what is actually true: the old
 * page told everyone "Your monitors are running" even when every analysis run
 * had been failing for a month.
 */

import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, Clock, Filter, Radar, SearchX } from "lucide-react";
import type { TrendMonitor } from "@/lib/api/trends-api";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { monitorHealth, nextRunUtc } from "@/components/trends/trend-utils";

export type EmptyKind = "no-monitors" | "failed" | "waiting" | "quiet" | "filtered";

export function emptyKindFor(monitors: TrendMonitor[], filtersActive: boolean): EmptyKind {
  if (filtersActive) return "filtered";
  const active = monitors.filter((m) => m.enabled === 1);
  if (active.length === 0) return "no-monitors";
  if (active.some((m) => monitorHealth(m) === "failed")) return "failed";
  if (active.every((m) => !m.last_run_at)) return "waiting";
  return "quiet";
}

export function TrendsEmpty({
  kind,
  monitors,
  onManage,
  onClearFilters,
}: {
  kind: EmptyKind;
  monitors: TrendMonitor[];
  onManage: () => void;
  onClearFilters: () => void;
}) {
  const active = monitors.filter((m) => m.enabled === 1);
  const failed = active.find((m) => monitorHealth(m) === "failed");
  const lastRead = active.reduce((n, m) => n + (m.last_run_items_analyzed ?? 0), 0);
  const minScore = active.length ? Math.min(...active.map((m) => m.min_signal_score)) : 0;
  const next = nextRunUtc();

  const content = {
    "no-monitors": {
      icon: <Radar />,
      title: "Tell Trends what to watch",
      body: "Add a monitor with a few keywords. It reads news and feeds for those keywords twice a day and surfaces what is worth posting about.",
      cta: "Set up a monitor",
      onCta: onManage,
    },
    failed: {
      icon: <AlertTriangle />,
      title: "The last run failed, so nothing new was found",
      body: `${failed?.name ?? "A monitor"} could not finish: ${failed?.last_error ?? "unknown error"}. Fix this and run it again from the Monitors panel above.`,
      cta: "Open monitors",
      onCta: onManage,
    },
    waiting: {
      icon: <Clock />,
      title: "Waiting for the first run",
      body: `Monitors run at 00:00 and 12:00 UTC. The next run is ${formatDistanceToNow(next, { addSuffix: true })}. You can also use Run now above.`,
      cta: "Review keywords",
      onCta: onManage,
    },
    quiet: {
      icon: <SearchX />,
      title: "Nothing cleared the bar yet",
      body: `The last run read ${lastRead} article${lastRead === 1 ? "" : "s"} and none became a trend with a signal of ${minScore} or higher. Broader keywords usually help.`,
      cta: "Edit keywords",
      onCta: onManage,
    },
    filtered: {
      icon: <Filter />,
      title: "No trends match these filters",
      body: "Try a different sentiment or clear the search.",
      cta: "Clear filters",
      onCta: onClearFilters,
    },
  }[kind];

  return (
    <Empty className="rounded-xl border border-dashed py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon">{content.icon}</EmptyMedia>
        <EmptyTitle>{content.title}</EmptyTitle>
        <EmptyDescription>{content.body}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant={kind === "no-monitors" ? "default" : "outline"} onClick={content.onCta}>
          {content.cta}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
