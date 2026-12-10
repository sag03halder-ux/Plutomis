"use client";

/**
 * Trends: the first step of the content flow (trend -> draft -> review ->
 * schedule). Shows what the monitors found, whether they are actually
 * healthy, and one action per trend: Write post.
 *
 * Detail pages and monitor settings live at /trends/topics/:id and
 * /trends/monitors.
 */

import { isCreditsExhaustedMessage } from "@/lib/credits-exhausted";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Loader2, RefreshCw, Search, Settings2 } from "lucide-react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  dismissTopic,
  generatePostFromTopic,
  listMonitorTopics,
  listTrendMonitors,
  runTrendMonitorNow,
  type TrendingTopic,
  type TrendMonitor,
} from "@/lib/api/trends-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PageLoader } from "@/components/PageLoader";
import { MonitorStrip } from "@/components/trends/MonitorStrip";
import { TrendRow } from "@/components/trends/TrendRow";
import { TrendDetailSheet } from "@/components/trends/TrendDetailSheet";
import { TrendsEmpty, emptyKindFor } from "@/components/trends/TrendsEmpty";
import { trendName } from "@/components/trends/trend-utils";
import { cn } from "@/lib/utils";

type Sort = "signal" | "newest";
type Sentiment = "all" | "positive" | "neutral" | "negative";

const SORTS: { value: Sort; label: string }[] = [
  { value: "signal", label: "Strongest" },
  { value: "newest", label: "Newest" },
];
const SENTIMENTS: { value: Sentiment; label: string }[] = [
  { value: "all", label: "All" },
  { value: "positive", label: "Positive" },
  { value: "neutral", label: "Neutral" },
  { value: "negative", label: "Negative" },
];

const detectedAt = (t: TrendingTopic) => new Date(t.ai_analyzed_at ?? t.created_at).getTime();

export default function TrendsPage() {
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();

  const [monitors, setMonitors] = useState<TrendMonitor[]>([]);
  const [topics, setTopics] = useState<TrendingTopic[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [sort, setSort] = useState<Sort>("signal");
  const [sentiment, setSentiment] = useState<Sentiment>("all");
  const [query, setQuery] = useState("");

  const [openId, setOpenId] = useState<string | null>(null);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [dismissTarget, setDismissTarget] = useState<TrendingTopic | null>(null);
  const [dismissing, setDismissing] = useState(false);

  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const [m, t] = await Promise.all([
        listTrendMonitors(workspaceId),
        listMonitorTopics(workspaceId, { limit: 100 }),
      ]);
      setMonitors(m);
      setTopics(t);
      setLoadError(null);
    } catch (err) {
      // Loud on purpose: the old page swallowed topic-load errors and showed
      // "your monitors are running" instead.
      setLoadError(err instanceof Error ? err.message : "Could not load trends");
    }
  }, [workspaceId]);

  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load]);

  // ── Actions
  const handleCreate = async (t: TrendingTopic) => {
    if (!workspaceId) return;
    setCreatingId(t.id);
    try {
      const created = await generatePostFromTopic(t.id, workspaceId);
      // The generate endpoint answers { generated_post_id, ... }; older answers carried the row itself.
      const newId = (created as { generated_post_id?: string } | null)?.generated_post_id ?? created?.id ?? null;
      setOpenId(null);
      toast.success("Draft created", {
        description: `From "${trendName(t)}". It is waiting for your review.`,
        // Opens the new draft itself in Posts, not just the review list.
        action: { label: "Review", onClick: () => navigate(newId ? `/posts?post=${encodeURIComponent(newId)}` : "/posts?tab=review") },
      });
    } catch (err) {
      if (!isCreditsExhaustedMessage(err instanceof Error ? err.message : null)) toast.error(err instanceof Error ? err.message : "Could not create the post"); // out of credits: the shared toast already says so
    } finally {
      setCreatingId(null);
    }
  };

  const handleRun = async (m: TrendMonitor) => {
    if (!workspaceId) return;
    setRunningId(m.id);
    try {
      await runTrendMonitorNow(m.id, workspaceId);
      toast.success("Run started", { description: "This can take a minute. The page refreshes by itself." });
      // The run is queued, not awaited: refresh a couple of times as it finishes.
      timers.current.push(window.setTimeout(load, 15_000), window.setTimeout(load, 45_000));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start the run");
    } finally {
      setRunningId(null);
    }
  };

  const handleDismiss = async () => {
    if (!workspaceId || !dismissTarget) return;
    setDismissing(true);
    try {
      await dismissTopic(dismissTarget.id, workspaceId);
      toast.success("Trend dismissed");
      setTopics((prev) => prev.filter((t) => t.id !== dismissTarget.id));
      if (openId === dismissTarget.id) setOpenId(null);
      setDismissTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not dismiss");
    } finally {
      setDismissing(false);
    }
  };

  // ── Derived list
  const filtersActive = sentiment !== "all" || query.trim() !== "";
  const clearFilters = () => {
    setSentiment("all");
    setQuery("");
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return topics
      .filter((t) => sentiment === "all" || t.ai_sentiment === sentiment)
      .filter(
        (t) =>
          !q ||
          trendName(t).toLowerCase().includes(q) ||
          (t.ai_summary ?? "").toLowerCase().includes(q) ||
          (t.matched_keywords ?? "").toLowerCase().includes(q),
      )
      .sort((a, b) =>
        sort === "signal"
          ? (b.ai_signal_score ?? 0) - (a.ai_signal_score ?? 0) || detectedAt(b) - detectedAt(a)
          : detectedAt(b) - detectedAt(a),
      );
  }, [topics, sentiment, query, sort]);

  const openTopic = topics.find((t) => t.id === openId) ?? null;
  const goMonitors = () => navigate("/trends/monitors");
  const goTopic = (t: TrendingTopic) => navigate(`/trends/topics/${t.id}`);

  if (loading) return <PageLoader label="Loading trends..." />;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Trends</h1>
          <p className="text-sm text-muted-foreground">
            {topics.length > 0
              ? `${topics.length} trend${topics.length === 1 ? "" : "s"} from your keywords. Pick one to turn into a draft.`
              : "What is moving in your keywords, ready to turn into posts."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={load}>
            <RefreshCw /> Refresh
          </Button>
          <Button variant="outline" onClick={goMonitors}>
            <Settings2 /> Monitors
          </Button>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm"
        >
          <span className="text-red-700 dark:text-red-300">Could not load trends: {loadError}</span>
          <Button size="sm" variant="outline" onClick={load}>
            Try again
          </Button>
        </div>
      )}

      {monitors.length > 0 && (
        <MonitorStrip monitors={monitors} runningId={runningId} onRun={handleRun} onManage={goMonitors} />
      )}

      {/* Filters */}
      {topics.length > 0 && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div role="tablist" aria-label="Sort trends" className="flex gap-1">
              {SORTS.map((s) => (
                <button
                  key={s.value}
                  role="tab"
                  type="button"
                  aria-selected={sort === s.value}
                  onClick={() => setSort(s.value)}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                    sort === s.value
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <div role="tablist" aria-label="Filter by sentiment" className="flex gap-1">
              {SENTIMENTS.map((s) => (
                <button
                  key={s.value}
                  role="tab"
                  type="button"
                  aria-selected={sentiment === s.value}
                  onClick={() => setSentiment(s.value)}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                    sentiment === s.value
                      ? "bg-muted text-foreground ring-1 ring-inset ring-border"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search trends"
              aria-label="Search trends"
              className="h-9 pl-9"
            />
          </div>
        </div>
      )}

      {/* List */}
      {visible.length === 0 ? (
        <TrendsEmpty
          kind={emptyKindFor(monitors, filtersActive && topics.length > 0)}
          monitors={monitors}
          onManage={goMonitors}
          onClearFilters={clearFilters}
        />
      ) : (
        <div className="space-y-2.5">
          {visible.map((t) => (
            <TrendRow
              key={t.id}
              topic={t}
              creating={creatingId === t.id}
              onOpen={(x) => setOpenId(x.id)}
              onCreate={handleCreate}
              onDismiss={setDismissTarget}
              onOpenPage={goTopic}
            />
          ))}
        </div>
      )}

      <TrendDetailSheet
        topic={openTopic}
        creating={openTopic !== null && creatingId === openTopic.id}
        open={!!openTopic}
        onOpenChange={(o) => {
          if (!o) setOpenId(null);
        }}
        onCreate={handleCreate}
        onDismiss={setDismissTarget}
        onOpenPage={goTopic}
      />

      <AlertDialog open={!!dismissTarget} onOpenChange={(o) => { if (!o) setDismissTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Dismiss this trend?</AlertDialogTitle>
            <AlertDialogDescription>
              {dismissTarget ? `"${trendName(dismissTarget)}" ` : ""}
              will be removed from your list. It will not come back unless it is detected again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                handleDismiss();
              }}
              disabled={dismissing}
            >
              {dismissing && <Loader2 className="mr-2 size-4 animate-spin" />}
              Dismiss
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
