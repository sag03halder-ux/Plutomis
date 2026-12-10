"use client";

import { useState } from "react";
import { formatDistanceToNow, parseISO } from "date-fns";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { MentionTextarea } from "@/components/tasks/MentionTextarea";
import { RefText } from "@/components/tasks/RefText";
import { useAuth } from "@/contexts/AuthContext";
import { useAddComment, useDeleteComment, useEditComment } from "@/hooks/useTasks";
import type { TaskComment } from "@/lib/api/tasks-api";

const MAX = 10000;

export const timeAgo = (iso: string) => {
  const d = parseISO(iso);
  return Number.isNaN(d.getTime()) ? "" : formatDistanceToNow(d, { addSuffix: true });
};

function CommentItem({ taskId, comment }: { taskId: string; comment: TaskComment }) {
  const { user } = useAuth();
  const edit = useEditComment(taskId);
  const remove = useDeleteComment(taskId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.body_md);
  const mine = !!user && user.id === comment.author.user_id;

  const save = () => {
    const body = draft.trim();
    if (!body || edit.isPending) return;
    if (body === comment.body_md) return setEditing(false);
    edit.mutate({ commentId: comment.id, body }, { onSuccess: () => setEditing(false) });
  };

  return (
    <li className="group flex gap-3">
      <MemberAvatar member={comment.author} className="mt-0.5 size-7" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs">
          <span className="text-sm font-medium">{comment.author.name}</span>
          <span className="text-muted-foreground">{timeAgo(comment.created_at)}</span>
          {comment.edited && <span className="text-muted-foreground">(edited)</span>}
          {mine && !editing && (
            <span className="ml-auto flex gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
              <Button
                variant="ghost"
                size="icon"
                className="size-6"
                aria-label="Edit comment"
                onClick={() => {
                  setDraft(comment.body_md);
                  setEditing(true);
                }}
              >
                <PencilIcon className="size-3.5" />
              </Button>
              <Button variant="ghost" size="icon" className="size-6" aria-label="Delete comment" onClick={() => remove.mutate(comment.id)}>
                <Trash2Icon className="size-3.5" />
              </Button>
            </span>
          )}
        </div>
        {editing ? (
          <div className="mt-1 space-y-2">
            <MentionTextarea value={draft} onChange={setDraft} onSubmit={save} onCancel={() => setEditing(false)} rows={3} maxLength={MAX} autoFocus aria-label="Edit comment" />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button size="sm" onClick={save} disabled={!draft.trim() || edit.isPending}>
                {edit.isPending ? "Saving..." : "Save"}
              </Button>
            </div>
          </div>
        ) : (
          <RefText text={comment.body_md} className="mt-0.5" />
        )}
      </div>
    </li>
  );
}

export function TaskComments({ taskId, comments }: { taskId: string; comments: TaskComment[] }) {
  const add = useAddComment(taskId);
  const [body, setBody] = useState("");

  const submit = () => {
    const text = body.trim();
    if (!text || add.isPending) return;
    add.mutate(text, { onSuccess: () => setBody("") });
  };

  return (
    <div className="space-y-4">
      {comments.length === 0 ? (
        <p className="text-sm text-muted-foreground">No comments yet. Start the conversation below.</p>
      ) : (
        <ul className="space-y-4">
          {comments.map((c) => (
            <CommentItem key={c.id} taskId={taskId} comment={c} />
          ))}
        </ul>
      )}
      <div className="space-y-2">
        <MentionTextarea value={body} onChange={setBody} onSubmit={submit} rows={3} maxLength={MAX} placeholder="Leave a comment. Type @ to mention someone." aria-label="New comment" />
        <div className="flex items-center justify-end gap-2">
          <span className="text-xs text-muted-foreground">Cmd+Enter to send</span>
          <Button size="sm" onClick={submit} disabled={!body.trim() || add.isPending}>
            {add.isPending ? "Posting..." : "Comment"}
          </Button>
        </div>
      </div>
    </div>
  );
}
