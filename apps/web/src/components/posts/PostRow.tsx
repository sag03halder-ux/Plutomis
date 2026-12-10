"use client";

/**
 * One row in the unified Posts list. The content area is a real <button>
 * that opens the detail sheet; the right edge carries a single contextual
 * primary action plus an overflow menu, so a row never shows more than two
 * controls.
 *
 * The actions are siblings of the content button, not children of a clickable
 * row: Radix menus make the page pointer-events:none while open, which sends
 * the trailing click to the nearest common ancestor and would otherwise open
 * the sheet every time the menu does.
 */

import {
  AlertCircle,
  Calendar,
  Check,
  Link as LinkIcon,
  MoreHorizontal,
  Sparkles,
  Trash2,
  TrendingUp,
  Wand2,
  X,
  Eye,
  PenLine,
  Pencil,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/posts/StatusBadge";
import {
  formatWhen,
  isCancellable,
  isDeletable,
  isEditable,
  isReviewable,
  stripTags,
  timeAgo,
  type UnifiedPost,
  topicLabel,
} from "@/components/posts/post-model";
import { cn } from "@/lib/utils";

export interface PostActions {
  onOpen: (p: UnifiedPost) => void;
  onApprove: (p: UnifiedPost) => void;
  onReject: (p: UnifiedPost) => void;
  onRefine: (p: UnifiedPost) => void;
  onEdit: (p: UnifiedPost) => void;
  onCancel: (p: UnifiedPost) => void;
  onDelete: (p: UnifiedPost) => void;
}

export function PostRow({
  post,
  accountName,
  actions,
}: {
  post: UnifiedPost;
  accountName: string | null;
  actions: PostActions;
}) {
  const reviewable = isReviewable(post);
  const cancellable = isCancellable(post);
  const deletable = isDeletable(post);
  const editable = isEditable(post);
  const isAI = post.source === "generated";
  const when = formatWhen(post.scheduledFor);

  return (
    <div
      className={cn(
        "flex flex-col rounded-xl border bg-card transition-colors sm:flex-row sm:items-stretch",
        "hover:border-foreground/20 hover:bg-muted/30",
      )}
    >
      <button
        type="button"
        onClick={() => actions.onOpen(post)}
        className="min-w-0 flex-1 space-y-2 rounded-t-xl p-4 text-left sm:rounded-l-xl sm:rounded-tr-none sm:pr-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <StatusBadge status={post.status} />
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            {isAI ? <Sparkles className="size-3" /> : <PenLine className="size-3" />}
            {isAI ? "AI draft" : "Written by you"}
          </span>
          {accountName && (
            <span className="truncate text-xs text-muted-foreground">· {accountName}</span>
          )}
          <span className="ml-auto text-xs text-muted-foreground">{timeAgo(post.createdAt)}</span>
        </span>

        <span className="line-clamp-3 break-words text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
          {stripTags(post.content) || <span className="italic text-muted-foreground">Empty post</span>}
        </span>

        {(when || post.primaryTopic || post.externalLink) && (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {when && (
              <span className="inline-flex items-center gap-1">
                <Calendar className="size-3" />
                {post.status === "published" ? "Published" : "Goes out"} {when}
              </span>
            )}
            {post.primaryTopic && (
              <span className="inline-flex items-center gap-1">
                <TrendingUp className="size-3" />
                {topicLabel(post)}
              </span>
            )}
            {post.externalLink && (
              <span className="inline-flex items-center gap-1">
                <LinkIcon className="size-3" /> Link attached
              </span>
            )}
          </span>
        )}

        {post.status === "failed" && post.errorMessage && (
          <span className="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
            <AlertCircle className="mt-0.5 size-3 shrink-0" />
            <span className="line-clamp-1">{post.errorMessage}</span>
          </span>
        )}
      </button>

      <div className="flex shrink-0 items-start justify-end gap-1.5 px-4 pb-3 sm:p-4 sm:pl-2">
        {reviewable && (
          <Button size="sm" onClick={() => actions.onApprove(post)}>
            <Check /> Approve
          </Button>
        )}
        {editable && (
          <Button size="sm" variant="outline" onClick={() => actions.onEdit(post)}>
            <Pencil /> Edit
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8" aria-label="More actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onSelect={() => actions.onOpen(post)}>
              <Eye className="size-4" /> Open
            </DropdownMenuItem>
            {reviewable && (
              <DropdownMenuItem onSelect={() => actions.onRefine(post)}>
                <Wand2 className="size-4" /> Refine with AI
              </DropdownMenuItem>
            )}
            {(reviewable || cancellable || deletable) && <DropdownMenuSeparator />}
            {reviewable && (
              <DropdownMenuItem
                onSelect={() => actions.onReject(post)}
                className="text-red-600 focus:text-red-600 dark:text-red-400"
              >
                <X className="size-4" /> Reject
              </DropdownMenuItem>
            )}
            {cancellable && (
              <DropdownMenuItem
                onSelect={() => actions.onCancel(post)}
                className="text-red-600 focus:text-red-600 dark:text-red-400"
              >
                <X className="size-4" /> Cancel scheduling
              </DropdownMenuItem>
            )}
            {deletable && (
              <DropdownMenuItem
                onSelect={() => actions.onDelete(post)}
                className="text-red-600 focus:text-red-600 dark:text-red-400"
              >
                <Trash2 className="size-4" /> Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
