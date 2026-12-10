"use client";

import { isCreditsExhaustedMessage } from "@/lib/credits-exhausted";
import { safeExternalUrl } from "@/lib/safe-link";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  getTopicDetail,
  generatePostFromTopic,
  dismissTopic,
  type TopicDetail,
} from "@/lib/api/trends-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageLoader } from "@/components/PageLoader";
import {
  ArrowLeft,
  Sparkles,
  TrendingUp,
  AlertTriangle,
  Tag,
  Building2,
  User as UserIcon,
  Package,
  ExternalLink,
  Calendar,
  Loader2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { confirmDialog } from "@/lib/dialogs";
import { SCORE_STYLES, scoreTier } from "@/components/trends/trend-utils";

// ---------------------------------------------------------------------------
// Sentiment helpers
// ---------------------------------------------------------------------------

const SENTIMENT_STYLES: Record<string, { color: string; bg: string; label: string }> = {
  positive: { color: "text-green-700", bg: "bg-green-100 dark:bg-green-900/30", label: "Positive" },
  negative: { color: "text-red-700", bg: "bg-red-100 dark:bg-red-900/30", label: "Negative" },
  neutral: { color: "text-slate-700", bg: "bg-slate-100 dark:bg-slate-800", label: "Neutral" },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

function parseJsonSafe<T>(s: string | null, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function TrendTopicDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const [data, setData] = useState<TopicDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);

  const load = async () => {
    if (!id || !workspaceId) return;
    setLoading(true);
    try {
      const d = await getTopicDetail(id, workspaceId);
      setData(d);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load topic");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [id, workspaceId]);

  const handleGenerate = async () => {
    if (!id || !workspaceId) return;
    setGenerating(true);
    try {
      await generatePostFromTopic(id, workspaceId);
      toast.success("Draft written. It is in the list below and in Posts.");
      await load();
    } catch (err) {
      if (!isCreditsExhaustedMessage(err instanceof Error ? err.message : null)) toast.error(err instanceof Error ? err.message : "Generation failed"); // out of credits: the shared toast already says so
    } finally {
      setGenerating(false);
    }
  };

  const handleDismiss = async () => {
    if (!id || !workspaceId) return;
    const ok = await confirmDialog({
      title: "Dismiss this topic?",
      description: "It won't appear in your active trends anymore.",
      confirmLabel: "Dismiss topic",
      destructive: true,
    });
    if (!ok) return;
    try {
      await dismissTopic(id, workspaceId);
      toast.success("Topic dismissed");
      navigate("/trends");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to dismiss");
    }
  };

  if (loading) {
    return <PageLoader />;
  }

  if (!data) {
    return (
      <div className="p-6">
        <Button variant="outline" onClick={() => navigate("/trends")}>
          <ArrowLeft className="size-4 mr-1" />
          Back to trends
        </Button>
        <p className="mt-4 text-sm text-muted-foreground">Topic not found.</p>
      </div>
    );
  }

  const { topic, monitor_name, source_name, source_type, generated_posts } = data;
  const sentiment = topic.ai_sentiment ? SENTIMENT_STYLES[topic.ai_sentiment] : null;
  const entities = parseJsonSafe<{ companies: string[]; people: string[]; products: string[] }>(
    topic.ai_entities,
    { companies: [], people: [], products: [] },
  );
  const matchedKw = parseJsonSafe<string[]>(topic.matched_keywords, []);

  return (
    <div className="flex flex-col gap-6 p-6 max-w-5xl">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Button variant="ghost" size="sm" onClick={() => navigate("/trends")} className="-ml-2">
            <ArrowLeft className="size-4 mr-1" />
            Back to trends
          </Button>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-bold leading-tight">
              {topic.ai_trend_name ?? topic.topic_title}
            </h1>
            {topic.ai_signal_score != null && (
              <Badge
                className="bg-primary/10 text-primary border-primary/20 text-sm"
                title={`Signal score ${topic.ai_signal_score} of 100`}
              >
                <TrendingUp className="size-3.5 mr-1" />
                {SCORE_STYLES[scoreTier(topic.ai_signal_score)].label} signal
              </Badge>
            )}
            {sentiment && (
              <Badge className={`${sentiment.bg} ${sentiment.color} border-0`}>
                {sentiment.label}
              </Badge>
            )}
            {topic.status !== "active" && (
              <Badge variant="outline">{topic.status}</Badge>
            )}
          </div>
          {topic.ai_trend_name && topic.ai_trend_name !== topic.topic_title && (
            <p className="text-xs text-muted-foreground mt-1">
              Source title: {topic.topic_title}
            </p>
          )}
        </div>
        <div className="flex gap-2 shrink-0">
          {topic.status === "active" && (
            <Button variant="outline" onClick={handleDismiss}>
              <Trash2 className="size-4 mr-1" />
              Dismiss
            </Button>
          )}
          <Button onClick={handleGenerate} disabled={generating || topic.status === "expired"}>
            {generating ? (
              <Loader2 className="size-4 mr-1 animate-spin" />
            ) : (
              <Sparkles className="size-4 mr-1" />
            )}
            Write post from this trend
          </Button>
        </div>
      </div>

      {/* AI Summary */}
      {topic.ai_summary && (
        <Card>
          <CardContent className="p-5">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2 mb-2">
              <Sparkles className="size-3.5" />
              AI Summary
            </h2>
            <p className="text-base leading-relaxed">{topic.ai_summary}</p>
          </CardContent>
        </Card>
      )}

      {/* Why trending */}
      {topic.ai_why_trending && (
        <Card>
          <CardContent className="p-5">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2 mb-2">
              <AlertTriangle className="size-3.5" />
              Why It's Trending
            </h2>
            <p className="text-base leading-relaxed italic">{topic.ai_why_trending}</p>
          </CardContent>
        </Card>
      )}

      {/* Metadata grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Monitor + source */}
        <Card>
          <CardContent className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
              Source
            </h2>
            {monitor_name && (
              <div>
                <p className="text-xs text-muted-foreground">Monitor</p>
                <p className="text-sm font-medium">{monitor_name}</p>
              </div>
            )}
            {source_name && (
              <div>
                <p className="text-xs text-muted-foreground">Source</p>
                <p className="text-sm font-medium">
                  {source_name}
                  {source_type && <span className="text-muted-foreground"> · {source_type}</span>}
                </p>
              </div>
            )}
            {/* only http(s): rows stored before the server filtered feed links may hold javascript: or other schemes */}
            {safeExternalUrl(topic.source_url) && (
              <a
                href={safeExternalUrl(topic.source_url) ?? undefined}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-primary hover:underline inline-flex items-center gap-1"
              >
                Open original
                <ExternalLink className="size-3" />
              </a>
            )}
            {topic.cross_source_count > 1 && (
              <Badge variant="outline" className="text-xs">
                Cross-source ({topic.cross_source_count})
              </Badge>
            )}
          </CardContent>
        </Card>

        {/* Entities */}
        <Card>
          <CardContent className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
              Entities
            </h2>
            {entities.companies.length > 0 && (
              <div>
                <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
                  <Building2 className="size-3" /> Companies
                </p>
                <div className="flex flex-wrap gap-1">
                  {entities.companies.map((c, i) => (
                    <Badge key={i} variant="secondary" className="text-xs">{c}</Badge>
                  ))}
                </div>
              </div>
            )}
            {entities.people.length > 0 && (
              <div>
                <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
                  <UserIcon className="size-3" /> People
                </p>
                <div className="flex flex-wrap gap-1">
                  {entities.people.map((p, i) => (
                    <Badge key={i} variant="secondary" className="text-xs">{p}</Badge>
                  ))}
                </div>
              </div>
            )}
            {entities.products.length > 0 && (
              <div>
                <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
                  <Package className="size-3" /> Products
                </p>
                <div className="flex flex-wrap gap-1">
                  {entities.products.map((p, i) => (
                    <Badge key={i} variant="secondary" className="text-xs">{p}</Badge>
                  ))}
                </div>
              </div>
            )}
            {entities.companies.length === 0 && entities.people.length === 0 && entities.products.length === 0 && (
              <p className="text-xs text-muted-foreground">No entities extracted.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Keywords + timing */}
      <Card>
        <CardContent className="p-5 space-y-3">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
            <Tag className="size-3.5" />
            Keywords & Timing
          </h2>
          {matchedKw.length > 0 && (
            <div>
              <p className="text-xs text-muted-foreground mb-1">Matched Keywords</p>
              <div className="flex flex-wrap gap-1">
                {matchedKw.map((k, i) => (
                  <Badge key={i} variant="outline" className="text-xs">{k}</Badge>
                ))}
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground flex items-center gap-1">
                <Calendar className="size-3" /> First Seen
              </p>
              <p className="font-medium">{formatDate(topic.first_seen_at)}</p>
            </div>
            {topic.ai_analyzed_at && (
              <div>
                <p className="text-xs text-muted-foreground">AI Analyzed</p>
                <p className="font-medium">{formatDate(topic.ai_analyzed_at)}</p>
              </div>
            )}
            {topic.peak_at && (
              <div>
                <p className="text-xs text-muted-foreground">Peak</p>
                <p className="font-medium">{formatDate(topic.peak_at)}</p>
              </div>
            )}
            {topic.expires_at && (
              <div>
                <p className="text-xs text-muted-foreground">Expires</p>
                <p className="font-medium">{formatDate(topic.expires_at)}</p>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Generated posts from this trend */}
      <Card>
        <CardContent className="p-5 space-y-3">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
            Generated Posts ({generated_posts.length})
          </h2>
          {generated_posts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No posts written from this trend yet. Use "Write post from this trend" above.
            </p>
          ) : (
            <div className="space-y-2">
              {generated_posts.map((p) => (
                <button
                  key={p.id}
                  onClick={() => navigate(`/posts?post=${encodeURIComponent(p.id)}`)}
                  className="block w-full text-left rounded-md border p-3 hover:border-primary/40 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <Badge variant="outline" className="text-[10px]">
                      {p.status}
                    </Badge>
                    <span className="text-[10px] text-muted-foreground">
                      {formatDate(p.created_at)}
                    </span>
                  </div>
                  <p className="text-sm line-clamp-3 whitespace-pre-wrap">{p.content}</p>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
