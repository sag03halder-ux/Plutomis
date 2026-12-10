"use client";

/**
 * Confirmation dialogs used by the unified Posts page:
 *   - ApproveDialog: schedule an AI draft (generated → scheduled), or, with
 *     mode "edit", change a scheduled AI post before it goes out
 *   - RejectDialog:  reject an AI draft with an optional reason
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Calendar, Link as LinkIcon, Loader2, X } from "lucide-react";
import type { LinkedinAccount } from "@plutomis/shared-types";
import { approveGeneratedPost, rejectGeneratedPost, rescheduleGeneratedPost } from "@/lib/api/trends-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import PostPreview from "@/components/posts/PostPreview";
import { escapeHtml, htmlToPlainText, type UnifiedPost } from "@/components/posts/post-model";
import { withZone } from "@/components/posts/workspace-timezone";

const TIMEZONES = [
  { value: "UTC", label: "UTC" },
  { value: "America/New_York", label: "Eastern Time (ET)" },
  { value: "America/Los_Angeles", label: "Pacific Time (PT)" },
  { value: "Europe/London", label: "London (GMT/BST)" },
  { value: "Europe/Paris", label: "Paris (CET/CEST)" },
  { value: "Asia/Kolkata", label: "India (IST)" },
  { value: "Asia/Singapore", label: "Singapore (SGT)" },
  { value: "Australia/Sydney", label: "Sydney (AEST)" },
];

const pad = (n: number) => String(n).padStart(2, "0");
/** A date as the value of a datetime-local input (browser-local time). */
const toLocalInput = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/**
 * The account a schedule dialog starts with: the post's own account when it is in the list and active (an AI draft is written for one
 * account), else the only active account, else none.
 */
export function defaultAccountId(post: Pick<UnifiedPost, "linkedinAccountId"> | null, accounts: LinkedinAccount[]): string {
  const active = accounts.filter((a: any) => a.status === "active");
  const own = post?.linkedinAccountId ? active.find((a: any) => a.id === post.linkedinAccountId) : undefined;
  if (own) return (own as any).id;
  return active.length === 1 ? (active[0] as any).id : "";
}

/** The zone a schedule dialog starts with: the post's own, then the workspace's, then UTC. */
export function defaultTimezone(post: Pick<UnifiedPost, "timezone"> | null, workspaceTimezone: string | null): string {
  return post?.timezone || workspaceTimezone || "UTC";
}

// ─── Approve & schedule ─────────────────────────────────────────────────────

export function ApproveDialog({
  post,
  workspaceId,
  accounts,
  workspaceTimezone = null,
  mode = "approve",
  open,
  onOpenChange,
  onApproved,
}: {
  post: UnifiedPost | null;
  workspaceId: string;
  accounts: LinkedinAccount[];
  /** The workspace's saved time zone (Content > Settings); the dialog starts there instead of UTC. */
  workspaceTimezone?: string | null;
  /** "edit": the post is already scheduled; change its text, time, account or link. */
  mode?: "approve" | "edit";
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onApproved: () => void;
}) {
  const editing = mode === "edit";
  const [accountId, setAccountId] = useState("");
  const [scheduledDatetime, setScheduledDatetime] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [externalLink, setExternalLink] = useState("");
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(9, 0, 0, 0);
      const current = editing && post?.scheduledFor ? new Date(post.scheduledFor) : null;
      setScheduledDatetime(toLocalInput(current && !Number.isNaN(current.getTime()) ? current : tomorrow));
      setAccountId(defaultAccountId(post, accounts));
      setExternalLink(editing ? post?.externalLink ?? "" : "");
      setTimezone(defaultTimezone(editing ? post : null, workspaceTimezone));
      setText(htmlToPlainText(post?.content ?? ""));
    }
    // `post` is keyed by id: a background list refresh must not wipe what the person typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, accounts, workspaceTimezone, editing, post?.id]);

  const handleApprove = async () => {
    if (!accountId) { toast.error("Select a LinkedIn account"); return; }
    if (!scheduledDatetime) { toast.error("Select a date and time"); return; }
    if (!post) return;
    setLoading(true);
    try {
      if (editing) {
        if (!text.trim()) { toast.error("The post is empty"); return; }
        const when = new Date(scheduledDatetime).toISOString();
        const before = post.scheduledFor ? new Date(post.scheduledFor) : null;
        await rescheduleGeneratedPost(post.id, workspaceId, {
          content: text,
          // Only what changed is checked again: an unchanged time or account is left as it is.
          scheduled_for: before && toLocalInput(before) === scheduledDatetime ? undefined : when,
          timezone,
          linkedin_account_id: accountId !== post.linkedinAccountId ? accountId : undefined,
          external_link: externalLink.trim() || null,
        });
        toast.success("Changes saved. It still publishes automatically.");
      } else {
        await approveGeneratedPost(workspaceId, {
          generated_post_id: post.id,
          linkedin_account_id: accountId,
          scheduled_for: new Date(scheduledDatetime).toISOString(),
          timezone,
          external_link: externalLink || undefined,
        });
        toast.success("Post scheduled! It will be published automatically.");
      }
      onApproved();
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : editing ? "Could not save the changes" : "Failed to schedule");
    } finally {
      setLoading(false);
    }
  };

  const selectedAccount = accounts.find((a: any) => a.id === accountId);
  const previewAccount = selectedAccount
    ? {
        account_name: selectedAccount.name ?? "LinkedIn Account",
        profile_picture_url: (selectedAccount as any).profile_picture_url ?? selectedAccount.profileUrl ?? undefined,
      }
    : undefined;
  const scheduledIso = scheduledDatetime ? new Date(scheduledDatetime).toISOString() : null;
  const zones = withZone(TIMEZONES, timezone);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col overflow-hidden rounded-xl p-0">
        <DialogHeader className="shrink-0 border-b px-6 py-4 text-left">
          <DialogTitle className="text-base">{editing ? "Edit scheduled post" : "Approve & schedule"}</DialogTitle>
          <DialogDescription className="text-xs">
            {editing
              ? "Change the text, time, account or link. It still publishes automatically."
              : "Pick an account and a time. The post publishes automatically."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:overflow-hidden">
          <div className="space-y-4 p-6 md:overflow-y-auto">
            {editing && (
              <div className="space-y-1.5">
                <Label htmlFor="scheduled-post-text">Post</Label>
                <Textarea
                  id="scheduled-post-text"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  rows={8}
                  className="text-sm leading-relaxed"
                />
                <p className="text-right font-mono text-[11px] text-muted-foreground">{text.length.toLocaleString()} / 3,000 chars</p>
              </div>
            )}

            <div className="space-y-1.5">
              <Label>LinkedIn account</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue placeholder="Select account..." />
                </SelectTrigger>
                <SelectContent>
                  {accounts.length === 0 && (
                    <SelectItem value="__none__" disabled>No accounts available</SelectItem>
                  )}
                  {accounts.map((acc: any) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.name ?? "LinkedIn Account"} {acc.status !== "active" ? `(${acc.status})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Publish at</Label>
                <Input
                  type="datetime-local"
                  value={scheduledDatetime}
                  onChange={(e) => setScheduledDatetime(e.target.value)}
                  className="h-9 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Timezone</Label>
                <Select value={timezone} onValueChange={setTimezone}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {zones.map((tz) => (
                      <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Link (optional)</Label>
              <div className="flex items-center gap-2">
                <LinkIcon className="size-4 shrink-0 text-muted-foreground" />
                <Input
                  type="url"
                  placeholder="https://..."
                  value={externalLink}
                  onChange={(e) => setExternalLink(e.target.value)}
                  className="h-9 text-sm"
                />
              </div>
              <p className="text-xs text-muted-foreground">Included as a link attachment.</p>
            </div>
          </div>

          <div className="flex min-h-0 flex-col border-t bg-muted/30 p-6 md:border-l md:border-t-0">
            <PostPreview
              post={{
                text: escapeHtml(editing ? text : post?.content ?? ""),
                external_link: externalLink || null,
                attachments: null,
              }}
              account={previewAccount}
              scheduledTime={scheduledIso}
              timezone={timezone}
              className="min-h-0 flex-1"
            />
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t bg-background px-6 py-3.5">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={loading}>
            Cancel
          </Button>
          <Button onClick={handleApprove} disabled={loading}>
            {loading ? <Loader2 className="animate-spin" /> : <Calendar />}
            {editing ? "Save changes" : "Schedule post"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Reject ─────────────────────────────────────────────────────────────────

export function RejectDialog({
  post,
  workspaceId,
  open,
  onOpenChange,
  onRejected,
}: {
  post: UnifiedPost | null;
  workspaceId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onRejected: () => void;
}) {
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) setReason("");
  }, [open]);

  if (!post) return null;

  const handleReject = async () => {
    setLoading(true);
    try {
      await rejectGeneratedPost(post.id, workspaceId, reason || undefined);
      toast.success("Post rejected");
      onRejected();
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to reject");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reject this post?</AlertDialogTitle>
          <AlertDialogDescription>
            Optionally provide a reason to help improve future generations.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="py-2">
          <Label htmlFor="reject-reason">Reason (optional)</Label>
          <Input
            id="reject-reason"
            className="mt-1.5"
            placeholder="Too promotional, off-brand, inaccurate..."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => onOpenChange(false)}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive hover:bg-destructive/90"
            onClick={handleReject}
            disabled={loading}
          >
            {loading ? <Loader2 className="mr-2 size-4 animate-spin" /> : <X className="mr-2 size-4" />}
            Reject post
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
