"use client";

/**
 * Unified Posts page — merged GeneratedPosts + ScheduledPosts.
 *
 * A single filterable list. Clicking a row opens the detail sheet; the row's
 * primary action and overflow menu cover approve / refine / reject / cancel /
 * delete. See `components/posts/post-model.ts` for the status model.
 *
 * The Refine flow is frontend-only: it calls generatePostFromTopic() and
 * overwrites the original row with updateGeneratedPost().
 *
 * See `.agents/skills/post-generation/SKILL.md` for the full design.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Search, TrendingUp, PenLine, FileText, MoreHorizontal, LayoutTemplate } from "lucide-react";
import type { LinkedinAccount } from "@plutomis/shared-types";
import { listGeneratedPosts, unscheduleGeneratedPost, type GeneratedPost } from "@/lib/api/trends-api";
import { feedApi } from "@/lib/api/feed-api";
import { accountsApi } from "@/lib/api/accounts-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { PageLoader } from "@/components/PageLoader";
import { RefineDialog } from "@/components/posts/RefineDialog";
import { ComposeDialog } from "@/components/posts/ComposeDialog";
import { PostRow, type PostActions } from "@/components/posts/PostRow";
import { PostDetailSheet } from "@/components/posts/PostDetailSheet";
import { ApproveDialog, RejectDialog } from "@/components/posts/PostDialogs";
import {
  FILTERS,
  GROUPS,
  STATUS_CONFIG,
  isScheduledAiPost,
  stripTags,
  toUnifiedPosts,
  type FilterValue,
  type UnifiedPost,
} from "@/components/posts/post-model";
import { useWorkspaceTimezone } from "@/components/posts/workspace-timezone";
import { cn } from "@/lib/utils";

const isFilter = (v: string | null): v is FilterValue =>
  !!v && FILTERS.some((f) => f.value === v);

export default function PostsPage() {
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [posts, setPosts] = useState<UnifiedPost[]>([]);
  const [accounts, setAccounts] = useState<LinkedinAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");

  // The filter lives in the URL so legacy redirects (?tab=scheduled) and
  // shared links land on the right view.
  const tabParam = searchParams.get("tab");
  const filter: FilterValue = isFilter(tabParam) ? tabParam : "all";
  const setFilter = (v: FilterValue) =>
    setSearchParams(v === "all" ? {} : { tab: v }, { replace: true });

  // Dialog targets
  const [openId, setOpenId] = useState<string | null>(null);
  const [approveTarget, setApproveTarget] = useState<UnifiedPost | null>(null);
  const [rejectTarget, setRejectTarget] = useState<UnifiedPost | null>(null);
  const [refineTarget, setRefineTarget] = useState<UnifiedPost | null>(null);
  const [cancelTarget, setCancelTarget] = useState<UnifiedPost | null>(null);
  const [showCompose, setShowCompose] = useState(false);
  const [editTarget, setEditTarget] = useState<UnifiedPost | null>(null);
  // A scheduled AI post is edited in the schedule dialog (text, time, account, link), not in Compose.
  const [rescheduleTarget, setRescheduleTarget] = useState<UnifiedPost | null>(null);
  const workspaceTimezone = useWorkspaceTimezone(workspaceId);

  // The command menu's "Write post" action links here with ?compose=1.
  useEffect(() => {
    if (searchParams.get("compose") !== "1") return;
    setShowCompose(true);
    const next = new URLSearchParams(searchParams);
    next.delete("compose");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // ?post=<id> opens that post (links from a trend's page, the calendar and the "draft created" toast). Done once the list has loaded.
  const deepLinkId = searchParams.get("post");
  useEffect(() => {
    if (!deepLinkId || loading) return;
    if (posts.some((p) => p.id === deepLinkId)) setOpenId(deepLinkId);
    else toast.info("That post is not in your latest posts any more.");
    const next = new URLSearchParams(searchParams);
    next.delete("post");
    setSearchParams(next, { replace: true });
  }, [deepLinkId, loading, posts, searchParams, setSearchParams]);

  const loadPosts = useCallback(async () => {
    if (!workspaceId) return;
    const [generated, scheduled] = await Promise.all([
      listGeneratedPosts(workspaceId, { limit: 100 }).catch(() => [] as GeneratedPost[]),
      feedApi
        .listScheduledPosts({ workspace_id: workspaceId, limit: 100 })
        .catch(() => ({ data: null })),
    ]);
    setPosts(toUnifiedPosts(generated, scheduled.data?.posts ?? []));
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    setLoading(true);
    Promise.all([
      accountsApi
        .listLinkedInAccounts({ workspace_id: workspaceId })
        .catch(() => ({ data: [] as LinkedinAccount[] })),
      loadPosts(),
    ])
      .then(([acctRes]) => setAccounts((acctRes.data ?? []) as LinkedinAccount[]))
      .catch((err) => {
        console.error("[Posts] load error", err);
        toast.error("Failed to load posts");
      })
      .finally(() => setLoading(false));
  }, [workspaceId, loadPosts]);

  const accountOf = useCallback(
    (id: string | null) => (id ? accounts.find((a: any) => a.id === id) : undefined),
    [accounts],
  );
  const accountName = useCallback(
    (id: string | null) => (accountOf(id) as any)?.name ?? null,
    [accountOf],
  );

  // ── Actions
  const handleCancel = async (p: UnifiedPost) => {
    setCancelTarget(null);
    if (isScheduledAiPost(p)) {
      try {
        await unscheduleGeneratedPost(p.id, workspaceId!);
        toast.success("Post cancelled. It is back in your drafts.");
        loadPosts();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to cancel post");
      }
      return;
    }
    try {
      const { error } = await feedApi.cancelPost(p.id);
      if (error) {
        toast.error("Failed to cancel: " + error.message);
        return;
      }
      toast.success("Post cancelled");
      loadPosts();
    } catch {
      toast.error("Failed to cancel post");
    }
  };

  const handleDelete = async (p: UnifiedPost) => {
    try {
      const { error } = await feedApi.updatePost({ post_id: p.id, status: "cancelled" });
      if (error) {
        toast.error("Failed to delete: " + error.message);
        return;
      }
      toast.success("Post deleted");
      loadPosts();
    } catch {
      toast.error("Failed to delete post");
    }
  };

  const actions: PostActions = {
    onOpen: (p) => setOpenId(p.id),
    onApprove: setApproveTarget,
    onReject: setRejectTarget,
    onRefine: setRefineTarget,
    onEdit: (p) => (isScheduledAiPost(p) ? setRescheduleTarget(p) : setEditTarget(p)),
    onCancel: setCancelTarget,
    onDelete: handleDelete,
  };

  // ── Derived list state
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    posts.forEach((p) => { c[p.status] = (c[p.status] ?? 0) + 1; });
    return c;
  }, [posts]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return posts.filter((p) => {
      if (filter !== "all" && p.status !== filter) return false;
      if (!q) return true;
      return (
        stripTags(p.content).toLowerCase().includes(q) ||
        (p.primaryTopic ?? "").toLowerCase().includes(q) ||
        (accountName(p.linkedinAccountId) ?? "").toLowerCase().includes(q)
      );
    });
  }, [posts, filter, query, accountName]);

  // On "All", split into sections; on a specific filter, one flat list.
  const sections = useMemo(() => {
    if (filter !== "all") return [{ key: filter, label: null as string | null, items: visible }];
    return GROUPS.map((g) => ({
      key: g.key,
      label: g.label,
      items: visible
        .filter((p) => g.statuses.includes(p.status))
        // Upcoming reads best soonest-first; everything else stays newest-first.
        .sort((a, b) =>
          g.key === "upcoming"
            ? new Date(a.scheduledFor ?? 0).getTime() - new Date(b.scheduledFor ?? 0).getTime()
            : 0,
        ),
    })).filter((s) => s.items.length > 0);
  }, [visible, filter]);

  const openPost = posts.find((p) => p.id === openId) ?? null;
  const openAccount = openPost ? accountOf(openPost.linkedinAccountId) : undefined;

  if (loading && posts.length === 0) {
    return <PageLoader label="Loading posts..." />;
  }

  const needsReview = counts.review ?? 0;
  const searching = query.trim().length > 0;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Posts</h1>
          <p className="text-sm text-muted-foreground">
            {needsReview > 0
              ? `${needsReview} AI draft${needsReview === 1 ? "" : "s"} waiting for your review.`
              : "Everything you've drafted, scheduled and published."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => navigate("/trends")}>
            <TrendingUp /> From a trend
          </Button>
          <Button onClick={() => setShowCompose(true)}>
            <PenLine /> Write post
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More post options">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onSelect={() => navigate("/post-templates")}>
                <LayoutTemplate className="size-4" /> Post templates
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Filters + search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Filter posts by status"
          className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 sm:pb-0"
        >
          {FILTERS.map((f) => {
            const active = filter === f.value;
            const n = f.value === "all" ? posts.length : counts[f.value] ?? 0;
            return (
              <button
                key={f.value}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setFilter(f.value)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                  active
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {f.label}
                {n > 0 && (
                  <span
                    className={cn(
                      "text-xs tabular-nums",
                      active ? "text-background/70" : "text-muted-foreground/70",
                    )}
                  >
                    {n}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search posts"
            aria-label="Search posts"
            className="h-9 pl-9"
          />
        </div>
      </div>

      {/* List */}
      {visible.length === 0 ? (
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileText />
            </EmptyMedia>
            <EmptyTitle>
              {searching
                ? "No posts match your search"
                : filter === "all"
                  ? "No posts yet"
                  : `No ${STATUS_CONFIG[filter].label.toLowerCase()} posts`}
            </EmptyTitle>
            <EmptyDescription>
              {searching
                ? "Try a different keyword, or clear the search."
                : filter === "all"
                  ? "Write one yourself, or get drafts from a trending topic."
                  : "Posts will show up here as they move through the pipeline."}
            </EmptyDescription>
          </EmptyHeader>
          {!searching && filter === "all" && (
            <EmptyContent>
              <Button onClick={() => setShowCompose(true)}>
                <PenLine /> Write post
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <div className="space-y-8">
          {sections.map((s) => (
            <section key={s.key} className="space-y-3">
              {s.label && (
                <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                  {s.label}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">
                    {s.items.length}
                  </span>
                </h2>
              )}
              <div className="space-y-2.5">
                {s.items.map((post) => (
                  <PostRow
                    key={`${post.source}-${post.id}`}
                    post={post}
                    accountName={accountName(post.linkedinAccountId)}
                    actions={actions}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Overlays */}
      <PostDetailSheet
        post={openPost}
        workspaceId={workspaceId!}
        account={
          openAccount
            ? {
                name: (openAccount as any).name ?? "LinkedIn Account",
                pictureUrl:
                  (openAccount as any).profile_picture_url ??
                  (openAccount as any).profileUrl ??
                  undefined,
              }
            : null
        }
        open={!!openPost}
        onOpenChange={(o) => { if (!o) setOpenId(null); }}
        onSaved={loadPosts}
        actions={actions}
      />

      {approveTarget && (
        <ApproveDialog
          post={approveTarget}
          workspaceId={workspaceId!}
          accounts={accounts}
          workspaceTimezone={workspaceTimezone}
          open
          onOpenChange={(o) => { if (!o) setApproveTarget(null); }}
          onApproved={loadPosts}
        />
      )}

      {rescheduleTarget && (
        <ApproveDialog
          mode="edit"
          post={rescheduleTarget}
          workspaceId={workspaceId!}
          accounts={accounts}
          workspaceTimezone={workspaceTimezone}
          open
          onOpenChange={(o) => { if (!o) setRescheduleTarget(null); }}
          onApproved={loadPosts}
        />
      )}

      {rejectTarget && (
        <RejectDialog
          post={rejectTarget}
          workspaceId={workspaceId!}
          open
          onOpenChange={(o) => { if (!o) setRejectTarget(null); }}
          onRejected={loadPosts}
        />
      )}

      {refineTarget?.raw && (
        <RefineDialog
          post={refineTarget.raw}
          workspaceId={workspaceId!}
          open
          onOpenChange={(o) => { if (!o) setRefineTarget(null); }}
          onRefined={loadPosts}
        />
      )}

      <AlertDialog open={!!cancelTarget} onOpenChange={(o) => { if (!o) setCancelTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this scheduled post?</AlertDialogTitle>
            <AlertDialogDescription>
              {cancelTarget && isScheduledAiPost(cancelTarget)
                ? "It won't publish. It goes back to your drafts, where you can edit it and schedule it again."
                : "It will be marked as cancelled and won't publish. You can delete it afterwards."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep scheduled</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={() => cancelTarget && handleCancel(cancelTarget)}
            >
              Cancel post
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ComposeDialog
        open={showCompose || !!editTarget}
        onOpenChange={(o) => {
          setShowCompose(o);
          if (!o) setEditTarget(null);
        }}
        post={editTarget}
        accounts={accounts}
        workspaceId={workspaceId!}
        workspaceTimezone={workspaceTimezone}
        onCreated={loadPosts}
      />
    </div>
  );
}
