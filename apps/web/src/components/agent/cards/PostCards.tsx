"use client";

import { Link } from "react-router-dom";
import { ArrowRight, Sparkles } from "lucide-react";
import type { PostDraft, PostItem } from "@/lib/api/agent-api";
import { Card, clip } from "@/components/agent/cards/shared";
import { cn } from "@/lib/utils";

const STATUS_TONE: Record<string, string> = {
  review: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
  draft: "bg-slate-500/10 text-slate-700 dark:text-slate-300",
  scheduled: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  published: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  rejected: "bg-red-500/10 text-red-700 dark:text-red-300",
  failed: "bg-red-500/10 text-red-700 dark:text-red-300",
};

export function PostDraftCard({ post }: { post: PostDraft }) {
  return (
    <Card>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs font-medium text-muted-foreground">
          <Sparkles className="size-3.5 shrink-0" />
          {post.revised ? "Revised draft" : `Draft${post.trend_name ? ` from "${clip(post.trend_name, 48)}"` : ""}`}
          {post.formula && <span className="rounded-full border px-2 py-0.5 font-normal" title="The hook formula this post follows">{post.formula.code} {post.formula.name}</span>}
        </p>
        <span className={cn("rounded-full px-2 py-0.5 text-xs", STATUS_TONE.review)}>Waiting for your review</span>
      </div>
      <p className="whitespace-pre-line px-4 py-3 text-sm leading-relaxed">{post.content}</p>
      {post.notes && post.notes.length > 0 && (
        <ul className="space-y-1 border-t bg-amber-500/5 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
          {post.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5">
        <p className="text-xs text-muted-foreground">Not published. You approve it in Posts.</p>
        <Link to="/posts?tab=review" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">Open in Posts <ArrowRight className="size-3" /></Link>
      </div>
    </Card>
  );
}

export function PostListCard({ posts }: { posts: PostItem[] }) {
  if (posts.length === 0) return <Card><p className="px-4 py-3 text-sm text-muted-foreground">No posts match.</p></Card>;
  return (
    <Card title={`${posts.length} post${posts.length === 1 ? "" : "s"}, newest first`}>
      <ul className="divide-y">
        {posts.map((p) => (
          <li key={p.id} className="space-y-1 px-4 py-3">
            <div className="flex items-center gap-2 text-xs">
              <span className={cn("rounded-full px-2 py-0.5", STATUS_TONE[p.status] ?? "bg-muted text-muted-foreground")}>{p.status}</span>
              <span className="text-muted-foreground">{p.source === "ai" ? "AI draft" : "Written by you"}</span>
              {p.scheduled_for && <span className="text-muted-foreground">{new Date(p.scheduled_for).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>}
            </div>
            <p className="line-clamp-2 text-sm leading-relaxed">{p.preview || "Empty post"}</p>
          </li>
        ))}
      </ul>
      <div className="border-t px-4 py-2.5"><Link to="/posts" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">Open Posts <ArrowRight className="size-3" /></Link></div>
    </Card>
  );
}
