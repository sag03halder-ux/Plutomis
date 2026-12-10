"use client";

/**
 * PostDetailSheet — one side panel for every post, AI-generated or manual.
 *
 * Read mode shows the LinkedIn-style preview plus a compact facts list.
 * AI drafts in draft/review can be edited in place (TipTap). Manual posts and
 * scheduled AI posts are edited in their own dialog (Edit post in the footer);
 * everything else is read-only. Contextual actions live in the sticky footer.
 * The hook formula and the model are not shown: they mean nothing to a reader.
 */

import { useEffect, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import CharacterCount from "@tiptap/extension-character-count";
import Placeholder from "@tiptap/extension-placeholder";
import { toast } from "sonner";
import { Check, Loader2, Pencil, Trash2, Wand2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import PostPreview from "@/components/posts/PostPreview";
import { postImageUrl } from "@/lib/api/feed-api";
import { StatusBadge } from "@/components/posts/StatusBadge";
import {
  escapeHtml,
  formatWhen,
  htmlToPlainText,
  isCancellable,
  isDeletable,
  isEditable,
  isReviewable,
  plainTextToHtml,
  type UnifiedPost,
} from "@/components/posts/post-model";
import type { PostActions } from "@/components/posts/PostRow";
import { updateGeneratedPost } from "@/lib/api/trends-api";

interface PostDetailSheetProps {
  post: UnifiedPost | null;
  workspaceId: string;
  account: { name: string; pictureUrl?: string } | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSaved: () => void;
  actions: PostActions;
}

export function PostDetailSheet({
  post,
  workspaceId,
  account,
  open,
  onOpenChange,
  onSaved,
  actions,
}: PostDetailSheetProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ hardBreak: { keepMarks: false } }),
      CharacterCount.configure({ limit: 10000 }),
      Placeholder.configure({ placeholder: "Edit post content..." }),
    ],
    content: "",
    editable: false,
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none focus:outline-none min-h-[240px] p-4 text-sm leading-relaxed [&_p]:mb-3 [&_p:last-child]:mb-0",
      },
    },
  });

  // Reset to read mode whenever a different post is opened.
  const postId = post?.id;
  const postContent = post?.content;
  useEffect(() => {
    if (!open || !editor || postContent === undefined) return;
    setEditing(false);
    editor.setEditable(false);
    editor.commands.setContent(plainTextToHtml(postContent));
  }, [open, postId, postContent, editor]);

  useEffect(() => {
    editor?.setEditable(editing);
    if (editing) editor?.commands.focus("end");
  }, [editing, editor]);

  if (!post) return null;

  const reviewable = isReviewable(post);
  const cancellable = isCancellable(post);
  const deletable = isDeletable(post);
  const editable = isEditable(post);
  const charCount = editor?.getText().length ?? 0;

  const handleSave = async () => {
    const html = editor?.getHTML() ?? "";
    if (!html || html === "<p></p>") {
      toast.error("Content is required");
      return;
    }
    setSaving(true);
    try {
      await updateGeneratedPost(post.id, workspaceId, { content: htmlToPlainText(html) });
      toast.success("Post updated");
      setEditing(false);
      onSaved();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  /** Close the sheet, then hand off to the page-level dialog for `fn`. */
  const handoff = (fn: (p: UnifiedPost) => void) => () => {
    onOpenChange(false);
    fn(post);
  };

  const facts: { label: string; value: string | null }[] = [
    { label: "Account", value: account?.name ?? null },
    { label: "Scheduled for", value: formatWhen(post.scheduledFor) },
    { label: post.trendId ? "Trend" : "Topic", value: post.primaryTopic },
    { label: "Link", value: post.externalLink },
    {
      label: "Images",
      value: post.attachments?.length ? `${post.attachments.length} attached` : null,
    },
  ].filter((f) => f.value);

  const metrics = [
    { label: "Impressions", value: post.impressions },
    { label: "Reactions", value: post.reactions },
    { label: "Comments", value: post.comments },
    { label: "Shares", value: post.shares },
  ];
  const hasMetrics = metrics.some((m) => m.value > 0);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="space-y-1 border-b px-6 py-4 pr-12 text-left">
          <div className="flex items-center gap-2.5">
            <SheetTitle className="text-base">
              {post.source === "generated" ? "AI draft" : "Your post"}
            </SheetTitle>
            <StatusBadge status={post.status} />
          </div>
          <SheetDescription className="text-xs">
            {editing
              ? "Editing. Changes are saved to this draft only."
              : "Preview of how this will look on LinkedIn."}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {editing ? (
            <div>
              <div className="overflow-hidden rounded-xl border ring-2 ring-primary/60">
                <EditorContent editor={editor} />
              </div>
              <p
                className={
                  "mt-1.5 text-right font-mono text-[11px] " +
                  (charCount > 3000 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")
                }
              >
                {charCount.toLocaleString()} chars{charCount > 3000 && " · LinkedIn caps posts at 3,000"}
              </p>
            </div>
          ) : (
            <PostPreview
              post={{
                text: escapeHtml(post.content),
                external_link: post.externalLink,
                attachments: post.attachments?.map((id) => ({ id, name: id, preview: postImageUrl(id, workspaceId) })) ?? null,
              }}
              account={
                account
                  ? { account_name: account.name, profile_picture_url: account.pictureUrl }
                  : undefined
              }
              scheduledTime={post.scheduledFor}
              className="h-auto"
            />
          )}

          {post.rejectionReason && (
            <div className="rounded-xl border border-red-500/25 bg-red-500/5 p-3">
              <p className="mb-1 text-xs font-medium text-red-700 dark:text-red-300">Rejection reason</p>
              <p className="text-sm text-red-800 dark:text-red-200">{post.rejectionReason}</p>
            </div>
          )}

          {post.status === "failed" && post.errorMessage && (
            <div className="rounded-xl border border-red-500/25 bg-red-500/5 p-3">
              <p className="mb-1 text-xs font-medium text-red-700 dark:text-red-300">Publishing error</p>
              <p className="text-sm text-red-800 dark:text-red-200">{post.errorMessage}</p>
            </div>
          )}

          {hasMetrics && (
            <div className="grid grid-cols-4 gap-2">
              {metrics.map((m) => (
                <div key={m.label} className="rounded-xl border p-3 text-center">
                  <p className="text-lg font-semibold tabular-nums">{m.value.toLocaleString()}</p>
                  <p className="text-[11px] text-muted-foreground">{m.label}</p>
                </div>
              ))}
            </div>
          )}

          {facts.length > 0 && !editing && (
            <dl className="divide-y rounded-xl border text-sm">
              {facts.map((f) => (
                <div key={f.label} className="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{f.label}</dt>
                  <dd className="min-w-0 truncate text-right font-medium">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {(editing || reviewable || editable || cancellable || deletable) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-background px-6 py-3.5">
            {editing ? (
              <>
                <Button variant="ghost" onClick={() => setEditing(false)} disabled={saving}>
                  Discard
                </Button>
                <Button onClick={handleSave} disabled={saving}>
                  {saving && <Loader2 className="animate-spin" />} Save changes
                </Button>
              </>
            ) : reviewable ? (
              <>
                <div className="flex items-center gap-1.5">
                  <Button variant="dangerGhost" size="sm" onClick={handoff(actions.onReject)}>
                    <X /> Reject
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                    <Pencil /> Edit
                  </Button>
                  <Button variant="outline" size="sm" onClick={handoff(actions.onRefine)}>
                    <Wand2 /> Refine with AI
                  </Button>
                </div>
                <Button onClick={handoff(actions.onApprove)}>
                  <Check /> Approve &amp; schedule
                </Button>
              </>
            ) : (
              <>
                {cancellable ? (
                  <Button variant="dangerGhost" onClick={handoff(actions.onCancel)}>
                    <X /> Cancel scheduling
                  </Button>
                ) : deletable ? (
                  <Button variant="dangerGhost" onClick={handoff(actions.onDelete)}>
                    <Trash2 /> Delete
                  </Button>
                ) : (
                  <span />
                )}
                {editable && (
                  <Button onClick={handoff(actions.onEdit)}>
                    <Pencil /> Edit post
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
