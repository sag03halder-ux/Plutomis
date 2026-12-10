"use client";

import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { motion } from "motion/react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  listTrendMonitors,
  createTrendMonitor,
  updateTrendMonitor,
  deleteTrendMonitor,
  runTrendMonitorNow,
  listMonitorTopics,
  type TrendMonitor,
  type TrendingTopic,
} from "@/lib/api/trends-api";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { PageLoader } from "@/components/PageLoader";
import { monitorNote } from "@/components/trends/trend-utils";
import { SharedKeywordsCard, sharedKeywordsKey } from "@/components/keywords/SharedKeywordsCard";
import { getSharedKeywords } from "@/lib/api/content-automation-api";
import { useQuery } from "@tanstack/react-query";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import {
  Plus,
  Edit,
  Trash2,
  Play,
  Pause,
  Loader2,
  AlertCircle,
  Sparkles,
  CheckCircle,
  Zap,
  TrendingUp,
  Search,
  ArrowUpRight,
  Activity,
  Clock,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types & defaults
// ---------------------------------------------------------------------------

interface MonitorFormData {
  name: string;
  min_signal_score: number;
  enabled: boolean;
}

const DEFAULT_FORM: MonitorFormData = {
  name: "",
  min_signal_score: 50,
  enabled: true,
};

function populateFormFromMonitor(m: TrendMonitor): MonitorFormData {
  return {
    name: m.name,
    min_signal_score: m.min_signal_score,
    enabled: m.enabled === 1,
  };
}

// ---------------------------------------------------------------------------
// Monitor form dialog
// ---------------------------------------------------------------------------

function MonitorFormDialog({
  open,
  onOpenChange,
  editing,
  workspaceId,
  keywordCount,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing?: TrendMonitor | null;
  workspaceId: string;
  /** keywords in the shared list (a monitor cannot be created without any) */
  keywordCount: number;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<MonitorFormData>(DEFAULT_FORM);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(editing ? populateFormFromMonitor(editing) : DEFAULT_FORM);
    }
  }, [open, editing]);

  const handleSubmit = async () => {
    if (!form.name.trim()) { toast.error("Name is required"); return; }
    if (keywordCount === 0) { toast.error("Add at least one keyword in the Keywords box first"); return; }

    setLoading(true);
    try {
      const payload = {
        workspace_id: workspaceId,
        name: form.name.trim(),
        // no keywords here: every monitor follows the workspace's one shared list (the Keywords box above the monitors)
        sources: [] as string[], // empty = query all 88 scraped feeds
        fetch_interval_hours: 12, // fixed: runs twice daily at 12 AM & PM UTC
        min_signal_score: form.min_signal_score,
        min_item_count: 3,
        max_items_per_run: 50,
        trend_age_limit_hours: 72,
        enabled: form.enabled,
      };

      if (editing) {
        await updateTrendMonitor({ id: editing.id, ...payload });
        toast.success("Monitor updated");
      } else {
        await createTrendMonitor(payload);
        toast.success("Monitor created");
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            {editing ? "Edit Monitor" : "New Monitor"}
          </DialogTitle>
          <DialogDescription>
            We surface the most relevant trends for your shared keywords at 12 AM and 12 PM UTC daily.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* Name */}
          <div className="space-y-1.5">
            <Label htmlFor="monitor-name">Monitor name</Label>
            <Input
              id="monitor-name"
              placeholder="e.g. AI Sales Automation"
              value={form.name}
              onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              autoFocus
            />
          </div>

          {/* Keywords: one shared list, edited in the Keywords box on the page */}
          <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            Keywords are one list for the whole workspace ({keywordCount} now). This monitor, Engagement and your posts all use it. Edit it in the Keywords box on this page.
          </p>

          {/* Signal score */}
          <div className="space-y-1.5">
            <Label htmlFor="signal">Minimum signal score: {form.min_signal_score}</Label>
            <input
              id="signal"
              type="range"
              min={20}
              max={90}
              step={5}
              value={form.min_signal_score}
              onChange={e => setForm(f => ({ ...f, min_signal_score: Number(e.target.value) }))}
              className="w-full accent-primary"
            />
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>More trends</span>
              <span>Fewer, higher quality</span>
            </div>
          </div>

          {/* Active toggle */}
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <div className="text-sm font-medium">Active</div>
              <div className="text-xs text-muted-foreground">Run on schedule</div>
            </div>
            <Switch
              checked={form.enabled}
              onCheckedChange={v => setForm(f => ({ ...f, enabled: v }))}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={loading || keywordCount === 0}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            {editing ? "Save changes" : "Create monitor"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Monitor card
// ---------------------------------------------------------------------------

function MonitorCard({
  monitor,
  onEdit,
  onDelete,
  onToggle,
  onRun,
  onView,
}: {
  monitor: TrendMonitor;
  onEdit: () => void;
  onDelete: () => void;
  onToggle: () => void;
  onRun: () => void;
  onView: () => void;
}) {
  let keywords: string[] = [];
  try { keywords = JSON.parse(monitor.keywords ?? "[]") ?? []; } catch {}

  const isActive = monitor.enabled === 1;
  const lastRun = monitor.last_run_at
    ? new Date(monitor.last_run_at).toLocaleString()
    : "Never";
  const trendCount = monitor.last_run_trends_persisted ?? "—";
  const note = monitorNote(monitor.last_error);

  return (
    <Card className={`transition-all ${isActive ? "" : "opacity-60"}`}>
      <CardContent className="p-4 space-y-3">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-sm truncate">{monitor.name}</h3>
              {isActive
                ? <span className="shrink-0 h-1.5 w-1.5 rounded-full bg-green-500" title="Active" />
                : <span className="shrink-0 h-1.5 w-1.5 rounded-full bg-muted-foreground" title="Paused" />
              }
            </div>
            <div className="text-xs text-muted-foreground mt-1">Updates at 12 AM &amp; 12 PM UTC</div>
          </div>
          {/* Actions */}
          <div className="flex items-center gap-1 shrink-0">
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onView} title="View trends">
              <TrendingUp className="h-3.5 w-3.5" />
            </Button>
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onRun} title="Run now">
              <Zap className="h-3.5 w-3.5" />
            </Button>
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onToggle} title={isActive ? "Pause" : "Resume"}>
              {isActive ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </Button>
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onEdit} title="Edit">
              <Edit className="h-3.5 w-3.5" />
            </Button>
            <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={onDelete} title="Delete">
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Keywords */}
        <div className="flex flex-wrap gap-1">
          {keywords.slice(0, 6).map(kw => (
            <Badge key={kw} variant="secondary" className="text-[10px] py-0">
              {kw}
            </Badge>
          ))}
          {keywords.length > 6 && (
            <Badge variant="outline" className="text-[10px] py-0">
              +{keywords.length - 6}
            </Badge>
          )}
          {keywords.length === 0 && (
            <span className="text-xs text-muted-foreground italic">No keywords</span>
          )}
        </div>

        {/* Stats row */}
        <div className="flex items-center gap-3 text-xs text-muted-foreground pt-1 border-t">
          <span title="Last run">Last: {lastRun}</span>
          <span className="text-primary font-medium" title="Trends found">
            {trendCount} trend{trendCount === 1 ? "" : "s"}
          </span>
        </div>

        {/* Error */}
        {note && (
          note.kind === "error" ? (
            <div className="rounded-md border border-destructive/20 bg-destructive/5 p-2 text-[10px] text-destructive flex items-start gap-1.5">
              <AlertCircle className="h-3 w-3 shrink-0 mt-0.5" />
              {note.text.slice(0, 100)}
            </div>
          ) : (
            <p className="text-[11px] leading-snug text-muted-foreground">{note.text}</p>
          )
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Topic viewer dialog
// ---------------------------------------------------------------------------

function MonitorTopicsDialog({
  open,
  onOpenChange,
  monitor,
  workspaceId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  monitor: TrendMonitor;
  workspaceId: string;
}) {
  const [topics, setTopics] = useState<TrendingTopic[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setLoading(true);
      listMonitorTopics(workspaceId, { monitor_id: monitor.id, limit: 50 })
        .then(setTopics)
        .catch(err => toast.error(err.message))
        .finally(() => setLoading(false));
    }
  }, [open, monitor.id, workspaceId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{monitor.name}</DialogTitle>
          <DialogDescription>
            AI-analyzed trends from {monitor.last_run_items_analyzed ?? 0} articles scanned
            {monitor.last_run_at ? ` · last run ${new Date(monitor.last_run_at).toLocaleString()}` : ""}.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <PageLoader size="section" />
        ) : topics.length === 0 ? (
          <div className="rounded-lg border p-10 text-center text-muted-foreground">
            <CheckCircle className="h-10 w-10 mx-auto mb-3 opacity-40" />
            <p className="text-sm font-medium mb-1">No trends yet</p>
            <p className="text-xs">
              Click &ldquo;Run now&rdquo; on the monitor, or wait for the next scheduled scan.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {topics.map(t => <TrendCard key={t.id} topic={t} />)}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// AI-analyzed trend card
// ---------------------------------------------------------------------------

export function TrendCard({ topic }: { topic: TrendingTopic }) {
  const navigate = useNavigate();
  let matchedKw: string[] = [];
  try { matchedKw = JSON.parse(topic.matched_keywords ?? "[]"); } catch {}

  const sentimentStyles =
    topic.ai_sentiment === "positive"
      ? { color: "text-emerald-500", bg: "bg-emerald-500/10" }
      : topic.ai_sentiment === "negative"
        ? { color: "text-red-500", bg: "bg-red-500/10" }
        : { color: "text-muted-foreground", bg: "bg-muted" };

  const score = topic.ai_signal_score ?? 0;

  return (
    <motion.button
      type="button"
      onClick={() => navigate(`/trends/topics/${topic.id}`)}
      whileHover={{ y: -2 }}
      transition={{ duration: 0.2 }}
      className="group relative w-full text-left overflow-hidden rounded-xl border border-border/40 bg-card p-5 transition-all duration-300 hover:border-primary/40 hover:shadow-lg card-glow"
    >
      {/* Hover gradient overlay */}
      <div className="absolute inset-0 bg-gradient-to-br from-primary/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" />

      <div className="relative flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground mb-1.5">
            <Sparkles className="size-3 text-primary/70" />
            <span className="font-medium uppercase tracking-wider">AI-analyzed</span>
          </div>
          <h4 className="font-semibold text-sm leading-snug line-clamp-2">
            {topic.ai_trend_name ?? topic.topic_title}
          </h4>
          {topic.ai_summary && (
            <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed line-clamp-2">
              {topic.ai_summary}
            </p>
          )}
        </div>

        {score > 0 && (
          <div className="text-right shrink-0">
            <div className="text-2xl font-bold tracking-tight tabular-nums text-primary">
              {score}
            </div>
            <div className="text-[9px] text-muted-foreground uppercase tracking-wider font-semibold">
              Signal
            </div>
            <div className="mt-1.5 h-1 w-12 rounded-full bg-muted overflow-hidden ml-auto">
              <motion.div
                className="h-full rounded-full bg-gradient-to-r from-primary to-violet-500"
                initial={{ width: 0 }}
                animate={{ width: `${score}%` }}
                transition={{ duration: 0.6, ease: "easeOut" }}
              />
            </div>
          </div>
        )}
      </div>

      {topic.ai_why_trending && (
        <div className="relative flex items-start gap-2 mt-3 border-l-2 border-primary/30 pl-3 py-1">
          <Sparkles className="size-3 text-primary/70 mt-0.5 shrink-0" />
          <p className="text-xs text-muted-foreground italic leading-relaxed line-clamp-2">
            {topic.ai_why_trending}
          </p>
        </div>
      )}

      <div className="relative flex flex-wrap items-center gap-1.5 mt-3">
        {matchedKw.slice(0, 4).map((k, i) => (
          <Badge key={i} variant="outline" className="text-[10px] py-0 font-normal">
            {k}
          </Badge>
        ))}
        {matchedKw.length > 4 && (
          <Badge variant="outline" className="text-[10px] py-0">
            +{matchedKw.length - 4}
          </Badge>
        )}
        {topic.ai_sentiment && (
          <Badge className={`${sentimentStyles.bg} ${sentimentStyles.color} border-0 text-[10px] py-0 capitalize font-semibold`}>
            {topic.ai_sentiment}
          </Badge>
        )}
        {topic.cross_source_count > 1 && (
          <Badge variant="outline" className="text-[10px] py-0 gap-1">
            <Activity className="size-2.5" />
            {topic.cross_source_count}
          </Badge>
        )}
        {topic.ai_analyzed_at && (
          <span className="ml-auto flex items-center gap-1 text-[10px] text-muted-foreground/70">
            <Clock className="size-2.5" />
            {formatDistanceToNow(new Date(topic.ai_analyzed_at), { addSuffix: true })}
          </span>
        )}
      </div>

      {/* Hover-reveal corner arrow */}
      <ArrowUpRight className="absolute top-3 right-3 size-3.5 text-primary opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" />
    </motion.button>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export default function TrendMonitorsPage() {
  const { workspaceId } = useWorkspace();
  const [monitors, setMonitors] = useState<TrendMonitor[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<TrendMonitor | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TrendMonitor | null>(null);
  const [viewingTopics, setViewingTopics] = useState<TrendMonitor | null>(null);

  const keywordsQ = useQuery({
    queryKey: sharedKeywordsKey(workspaceId),
    queryFn: () => getSharedKeywords(workspaceId!),
    enabled: !!workspaceId,
  });
  const keywordCount = keywordsQ.data?.keywords.length ?? 0;

  const load = async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const data = await listTrendMonitors(workspaceId);
      setMonitors(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load monitors");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [workspaceId]);

  const filtered = useMemo(
    () => monitors.filter(m => m.name.toLowerCase().includes(search.toLowerCase())),
    [monitors, search],
  );

  const handleRun = async (m: TrendMonitor) => {
    if (!workspaceId) return;
    try {
      await runTrendMonitorNow(m.id, workspaceId);
      toast.success(`Queued. Trends appear in 1-2 minutes.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to queue run");
    }
  };

  const handleToggle = async (m: TrendMonitor) => {
    if (!workspaceId) return;
    try {
      await updateTrendMonitor({ id: m.id, workspace_id: workspaceId, enabled: m.enabled !== 1 });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to toggle");
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || !workspaceId) return;
    try {
      await deleteTrendMonitor(deleteTarget.id, workspaceId);
      toast.success("Monitor deleted");
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete");
    }
  };

  const activeCount = monitors.filter(m => m.enabled === 1).length;

  return (
    <div className="container mx-auto p-6 space-y-6 max-w-5xl">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Sparkles className="h-6 w-6 text-primary" />
            Trend Monitors
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {activeCount > 0
              ? `${activeCount} active monitor${activeCount === 1 ? "" : "s"} · runs at 12:00 AM & PM UTC`
              : "Set your keywords, we surface the trends at 12 AM and 12 PM UTC daily."}
          </p>
        </div>
        <Button onClick={() => { setEditingMonitor(null); setFormOpen(true); }} className="shrink-0">
          <Plus className="h-4 w-4 mr-2" />
          New Monitor
        </Button>
      </div>

      {/* The one shared keyword list: the same one Engagement and your posts use */}
      <SharedKeywordsCard source="trends" description="Every monitor watches for these. It is one list for the whole workspace: Engagement and your posts use the same one, so changing it here changes it there." onSaved={load} />

      {/* Search */}
      {monitors.length > 0 && (
        <div className="relative max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search monitors..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
      )}

      {/* Grid */}
      {loading ? (
        <PageLoader size="section" />
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="p-12 text-center">
            <Sparkles className="h-12 w-12 mx-auto text-muted-foreground/40 mb-4" />
            <h3 className="font-semibold text-base mb-1">
              {monitors.length === 0 ? "No monitors yet" : "No matches"}
            </h3>
            <p className="text-sm text-muted-foreground mb-5 max-w-sm mx-auto">
              {monitors.length === 0
                ? "Add keywords in the box above and we'll surface the most relevant trends from our daily analysis."
                : "Try a different search term."}
            </p>
            {monitors.length === 0 && (
              <Button onClick={() => { setEditingMonitor(null); setFormOpen(true); }}>
                <Plus className="h-4 w-4 mr-2" />
                Create your first monitor
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map(m => (
            <MonitorCard
              key={m.id}
              monitor={m}
              onEdit={() => { setEditingMonitor(m); setFormOpen(true); }}
              onDelete={() => setDeleteTarget(m)}
              onToggle={() => handleToggle(m)}
              onRun={() => handleRun(m)}
              onView={() => setViewingTopics(m)}
            />
          ))}
        </div>
      )}

      {/* Form dialog */}
      <MonitorFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        editing={editingMonitor}
        workspaceId={workspaceId!}
        keywordCount={keywordCount}
        onSaved={load}
      />

      {/* Topics viewer */}
      {viewingTopics && (
        <MonitorTopicsDialog
          open={!!viewingTopics}
          onOpenChange={o => { if (!o) setViewingTopics(null); }}
          monitor={viewingTopics}
          workspaceId={workspaceId!}
        />
      )}

      {/* Delete confirm */}
      <AlertDialog open={!!deleteTarget} onOpenChange={o => { if (!o) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{deleteTarget?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes all trends it produced. Cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-destructive hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
