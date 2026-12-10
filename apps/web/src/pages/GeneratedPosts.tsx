"use client";

import { useState, useEffect, useCallback } from "react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import CharacterCount from "@tiptap/extension-character-count";
import Placeholder from "@tiptap/extension-placeholder";
import {
  listGeneratedPosts,
  updateGeneratedPost,
  approveGeneratedPost,
  rejectGeneratedPost,
  type GeneratedPost,
  type GeneratedPostStatus,
} from "@/lib/api/trends-api";
import { accountsApi } from "@/lib/api/accounts-api";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageLoader } from "@/components/PageLoader";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Eye,
  Edit,
  Check,
  X,
  Loader2,
  Zap,
  Clock,
  TrendingUp,
  Calendar,
  MessageSquare,
  Link as LinkIcon,
  Sparkles,
} from "lucide-react";
import type { LinkedinAccount } from "@plutomis/shared-types";
import PostPreview from "@/components/posts/PostPreview";

// ---------------------------------------------------------------------------
// Status config
// ---------------------------------------------------------------------------

const STATUS_CONFIG: Record<GeneratedPostStatus, { label: string; cls: string; icon: React.ElementType }> = {
  draft: { label: "Draft", cls: "bg-gray-500/10 text-gray-600 border-gray-500/20", icon: Edit },
  review: { label: "Review", cls: "bg-blue-500/10 text-blue-600 border-blue-500/20", icon: Eye },
  scheduled: { label: "Scheduled", cls: "bg-green-500/10 text-green-600 border-green-500/20", icon: Clock },
  published: { label: "Published", cls: "bg-purple-500/10 text-purple-600 border-purple-500/20", icon: Check },
  rejected: { label: "Rejected", cls: "bg-red-500/10 text-red-600 border-red-500/20", icon: X },
};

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

/** Convert plain-text newlines from AI response into HTML paragraphs for TipTap */
function plainTextToHtml(text: string): string {
  // Guard: if text looks like HTML, return it as-is (already converted)
  if (text.includes("<p>") || text.includes("<br")) return text;
  if (!text.includes("\n")) return text;
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${para.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * Reverse TipTap HTML → plain text with paragraph spacing (\n\n between paragraphs).
 * <p> tags become paragraph breaks; <br> become single newlines.
 * This ensures stored content stays in plain text so LinkedIn gets proper spacing.
 */
function htmlToPlainText(html: string): string {
  if (!html || html === "<p></p>") return "";
  return html
    // Replace <p>...</p> blocks with text + \n\n
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => {
      const text = inner.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "");
      return text.trim() + "\n\n";
    })
    // Clean up any remaining <br> in loose text
    .replace(/<br\s*\/?>/gi, "\n")
    // Remove all remaining HTML tags
    .replace(/<[^>]+>/g, "")
    // Normalize multiple blank lines to exactly 2 newlines
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function StatusBadge({ status }: { status: GeneratedPostStatus }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.draft;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border ${cfg.cls}`}>
      <cfg.icon className="size-3" />
      {cfg.label}
    </span>
  );
}

function truncate(text: string, max: number) {
  if (text.length <= max) return text;
  return text.slice(0, max).trimEnd() + "…";
}

function formatDuration(ms: number | null) {
  if (!ms) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

// ---------------------------------------------------------------------------
// View/edit dialog
// ---------------------------------------------------------------------------

interface ViewEditDialogProps {
  post: GeneratedPost | null;
  workspaceId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSaved: () => void;
  onApprove: (post: GeneratedPost) => void;
  onReject: (post: GeneratedPost) => void;
}

function ViewEditDialog({ post, workspaceId, open, onOpenChange, onSaved, onApprove, onReject }: ViewEditDialogProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ hardBreak: { keepMarks: false } }),
      CharacterCount.configure({ limit: 10000 }),
      Placeholder.configure({ placeholder: "Edit post content..." }),
    ],
    content: plainTextToHtml(post?.content ?? ""),
    editable: editing,
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none focus:outline-none min-h-[200px] p-4 text-sm leading-relaxed",
      },
    },
  });

  useEffect(() => {
    if (open && post) {
      setEditing(false);
      setTimeout(() => {
        editor?.commands.setContent(plainTextToHtml(post.content));
      }, 50);
    }
  }, [open, post, editor]);

  if (!post) return null;

  const canEdit = post.status === "draft" || post.status === "review";
  const canAct = canEdit;

  const handleSave = async () => {
    const html = editor?.getHTML() ?? "";
    if (!html || html === "<p></p>") { toast.error("Content is required"); return; }
    setSaving(true);
    try {
      // Store plain text with \n\n paragraph spacing — not TipTap HTML.
      // LinkedIn needs \n\n between paragraphs; HTML corrupts spacing on publish.
      await updateGeneratedPost(post.id, workspaceId, { content: htmlToPlainText(html) });
      toast.success("Post updated");
      onSaved();
      setEditing(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const charCount = (editor?.getText() ?? "").length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between">
            <DialogTitle>Generated Post</DialogTitle>
            <StatusBadge status={post.status} />
          </div>
          <DialogDescription className="flex items-center gap-3 flex-wrap">
            {post.primary_topic && (
              <span className="inline-flex items-center gap-1 bg-muted px-2 py-0.5 rounded text-xs">
                <TrendingUp className="size-3" /> {post.primary_topic}
              </span>
            )}
            {post.post_type && (
              <span className="inline-flex items-center gap-1 bg-muted px-2 py-0.5 rounded text-xs">
                {post.post_type}
              </span>
            )}
            {post.generation_time_ms && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Clock className="size-3" /> {formatDuration(post.generation_time_ms)}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Meta */}
          {post.model_used && (
            <div className="text-xs text-muted-foreground">
              Model: <span className="font-mono">{post.model_used}</span>
            </div>
          )}

          {/* Content */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <Label className="text-xs text-muted-foreground">Content</Label>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground font-mono">{charCount}</span>
                {canEdit && !editing && (
                  <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                    <Edit className="size-3 mr-1" /> Edit
                  </Button>
                )}
              </div>
            </div>
            {/* Read-only: render the stored plain text with whitespace-pre-wrap so
                \n\n paragraph breaks actually show. This matches Schedule Post's
                view dialog (ScheduledPosts.tsx:717) and the PostPreview component.
                The `prose` class on TipTap is a no-op here because the
                @tailwindcss/typography plugin is not installed, so falling back to
                the same approach Schedule Post uses keeps the spacing 1:1. */}
            {!editing ? (
              <div className="rounded-lg border bg-muted/20 dark:bg-muted/10 p-4 max-h-[60vh] overflow-y-auto">
                <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground break-words [overflow-wrap:anywhere]">
                  {post.content}
                </p>
              </div>
            ) : (
              <div className="rounded-lg border overflow-hidden ring-2 ring-primary">
                <EditorContent editor={editor} />
              </div>
            )}
          </div>

          {/* Engagement stats */}
          {(post.impressions > 0 || post.reactions > 0 || post.comments > 0 || post.shares > 0) && (
            <div className="grid grid-cols-4 gap-3">
              {[
                { label: "Impressions", value: post.impressions },
                { label: "Reactions", value: post.reactions },
                { label: "Comments", value: post.comments },
                { label: "Shares", value: post.shares },
              ].map(s => (
                <div key={s.label} className="rounded-lg border p-3 text-center">
                  <p className="text-lg font-bold">{s.value.toLocaleString()}</p>
                  <p className="text-xs text-muted-foreground">{s.label}</p>
                </div>
              ))}
            </div>
          )}

          {/* Rejection reason */}
          {post.rejection_reason && (
            <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-3">
              <p className="text-xs font-medium text-red-600 mb-1">Rejection reason</p>
              <p className="text-sm text-red-700 dark:text-red-400">{post.rejection_reason}</p>
            </div>
          )}

          {/* Scheduled time */}
          {post.scheduled_for && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Calendar className="size-4" />
              Scheduled for {new Date(post.scheduled_for).toLocaleString()}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          {editing ? (
            <>
              <Button variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
              <Button onClick={handleSave} disabled={saving}>
                {saving && <Loader2 className="size-4 mr-2 animate-spin" />}
                Save Changes
              </Button>
            </>
          ) : (
            <>
              {canAct && (
                <>
                  {/* Secondary destructive action — ghost weight, red theming on
                      every state (incl. hover). Used to be variant="outline"
                      with a className override, but the outline variant's
                      `hover:text-accent-foreground` would turn the text white
                      on hover, beating the explicit hover:bg-red-50. */}
                  <Button
                    variant="dangerGhost"
                    onClick={() => { onOpenChange(false); onReject(post); }}
                  >
                    Reject
                  </Button>
                  <Button onClick={() => { onOpenChange(false); onApprove(post); }}>
                    <Check /> Approve &amp; Schedule
                  </Button>
                </>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Approve dialog
// ---------------------------------------------------------------------------

interface ApproveDialogProps {
  post: GeneratedPost | null;
  workspaceId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onApproved: () => void;
}

function ApproveDialog({ post, workspaceId, open, onOpenChange, onApproved }: ApproveDialogProps) {
  const [accountId, setAccountId] = useState("");
  const [scheduledDatetime, setScheduledDatetime] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [externalLink, setExternalLink] = useState("");
  const [loading, setLoading] = useState(false);
  const [accounts, setAccounts] = useState<LinkedinAccount[]>([]);

  useEffect(() => {
    if (open) {
      // Default to tomorrow at 9am
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(9, 0, 0, 0);
      const pad = (n: number) => String(n).padStart(2, "0");
      setScheduledDatetime(
        `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T${pad(tomorrow.getHours())}:${pad(tomorrow.getMinutes())}`
      );
      setAccountId("");
      setExternalLink("");
      setTimezone("UTC");

      // Load accounts
      accountsApi.listLinkedInAccounts({ workspace_id: workspaceId }).then(({ data }) => {
        setAccounts(data ?? []);
        if (data && data.length > 0) {
          const active = data.find((a: any) => a.status === "active");
          setAccountId(active?.id ?? data[0].id ?? "");
        }
      }).catch(() => toast.error("Failed to load LinkedIn accounts"));
    }
  }, [open, workspaceId]);

  const handleApprove = async () => {
    if (!accountId) { toast.error("Select a LinkedIn account"); return; }
    if (!scheduledDatetime) { toast.error("Select a date and time"); return; }
    const scheduledIso = new Date(scheduledDatetime).toISOString();
    setLoading(true);
    try {
      await approveGeneratedPost(workspaceId, {
        generated_post_id: post!.id,
        linkedin_account_id: accountId,
        scheduled_for: scheduledIso,
        timezone,
        external_link: externalLink || undefined,
      });
      toast.success("Post scheduled! It will be published automatically.");
      onApproved();
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to schedule");
    } finally {
      setLoading(false);
    }
  };

  // Build the preview account shape PostPreview expects.
  // LinkedinAccount (shared-types) only exposes id/name/profileUrl/status —
  // PostPreview falls back to a generated avatar when profile_picture_url is
  // missing, so account_name + profileUrl is enough here.
  const selectedAccount = accounts.find((a: any) => a.id === accountId);
  const previewAccount = selectedAccount
    ? {
        account_name: selectedAccount.name ?? "LinkedIn Account",
        profile_picture_url: (selectedAccount as any).profile_picture_url ?? selectedAccount.profileUrl ?? undefined,
      }
    : undefined;
  // ISO string of the chosen datetime — null if blank
  const scheduledIso = scheduledDatetime ? new Date(scheduledDatetime).toISOString() : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[90vh] p-0 flex flex-col overflow-hidden rounded-xl">
        {/* Accent strip — same as SchedulePostDialog */}
        <div className="h-[2px] bg-primary/10 dark:bg-primary/20 rounded-t-xl shrink-0" />
        <DialogHeader className="px-6 pt-5 pb-4 border-b shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary/10 dark:bg-primary/20 flex items-center justify-center">
              <Check className="w-3.5 h-3.5 text-primary" />
            </div>
            <DialogTitle className="text-base font-semibold">Approve &amp; Schedule Post</DialogTitle>
          </div>
          <DialogDescription className="text-xs text-muted-foreground mt-1">
            Choose when and where to publish this generated post.
          </DialogDescription>
        </DialogHeader>

        {/* Two-column body — form on the left, live preview on the right
            (mirrors SchedulePostDialog so the user can SEE the spacing render
            before approving). grid-rows-1 forces the single implicit row to
            take the available height instead of growing with content, so each
            column can scroll inside its own bounded cell. */}
        <div className="grid grid-cols-2 grid-rows-1 gap-0 flex-1 min-h-0 overflow-hidden">
          {/* Left: Form */}
          <div className="p-5 overflow-y-auto border-r space-y-4 min-h-0">
            {/* LinkedIn Account */}
            <div className="space-y-1.5">
              <Label>LinkedIn Account *</Label>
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

            {/* Schedule datetime */}
            <div className="space-y-1.5">
              <Label>Publish at *</Label>
              <Input
                type="datetime-local"
                value={scheduledDatetime}
                onChange={e => setScheduledDatetime(e.target.value)}
                className="h-9 text-sm"
              />
            </div>

            {/* Timezone */}
            <div className="space-y-1.5">
              <Label>Timezone</Label>
              <Select value={timezone} onValueChange={setTimezone}>
                <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TIMEZONES.map(tz => (
                    <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* External link */}
            <div className="space-y-1.5">
              <Label>External link (optional)</Label>
              <div className="flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-muted-foreground shrink-0" />
                <Input
                  type="url"
                  placeholder="https://..."
                  value={externalLink}
                  onChange={e => setExternalLink(e.target.value)}
                  className="h-9 text-sm"
                />
              </div>
              <p className="text-xs text-muted-foreground">Will be included as a link attachment.</p>
            </div>
          </div>

          {/* Right: Live preview — same component Schedule Post uses, so the
              spacing the user sees here is exactly what gets published.
              Outer padding is here so the Card itself sits flush without
              double-padding; the Card has its own internal scroll. */}
          <div className="p-5 bg-muted/20 dark:bg-muted/10 min-h-0 overflow-hidden flex flex-col">
            <PostPreview
              post={{
                text: post?.content ?? "",
                external_link: externalLink || null,
                attachments: null,
                status: scheduledIso ? "scheduled" : "draft",
              }}
              account={previewAccount}
              scheduledTime={scheduledIso}
              timezone={timezone}
              className="flex-1 min-h-0"
            />
          </div>
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-background shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
            Cancel
          </Button>
          <Button onClick={handleApprove} disabled={loading}>
            {loading && <Loader2 className="size-4 mr-2 animate-spin" />}
            <Calendar className="size-4 mr-2" />
            Schedule Post
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Reject dialog
// ---------------------------------------------------------------------------

interface RejectDialogProps {
  post: GeneratedPost | null;
  workspaceId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onRejected: () => void;
}

function RejectDialog({ post, workspaceId, open, onOpenChange, onRejected }: RejectDialogProps) {
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) setReason("");
  }, [open]);

  const handleReject = async () => {
    setLoading(true);
    try {
      await rejectGeneratedPost(post!.id, workspaceId, reason || undefined);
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
            onChange={e => setReason(e.target.value)}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => onOpenChange(false)}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive hover:bg-destructive/90"
            onClick={handleReject}
            disabled={loading}
          >
            {loading ? <Loader2 className="size-4 mr-2 animate-spin" /> : <X className="size-4 mr-2" />}
            Reject Post
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

const TABS: { value: GeneratedPostStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "review", label: "Review" },
  { value: "draft", label: "Draft" },
  { value: "scheduled", label: "Scheduled" },
  { value: "published", label: "Published" },
  { value: "rejected", label: "Rejected" },
];

export default function GeneratedPostsPage() {
  const { workspaceId } = useWorkspace();
  const [posts, setPosts] = useState<GeneratedPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<GeneratedPostStatus | "all">("review");
  const [selectedPost, setSelectedPost] = useState<GeneratedPost | null>(null);
  const [approveTarget, setApproveTarget] = useState<GeneratedPost | null>(null);
  const [rejectTarget, setRejectTarget] = useState<GeneratedPost | null>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(true);

  // All hooks must run on every render. Effects are unconditional; guards live inside.
  useEffect(() => {
    if (!workspaceId) return;
    setLoadingAccounts(true);
    accountsApi.listLinkedInAccounts({ workspace_id: workspaceId })
      .then(({ data }) => setAccounts(data ?? []))
      .catch(() => toast.error("Failed to load LinkedIn accounts"))
      .finally(() => setLoadingAccounts(false));
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    if (accounts.length === 0) {
      // No accounts yet → clear posts and stop loading spinner.
      setPosts([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    listGeneratedPosts(workspaceId, { limit: 100 })
      .then((data) => {
        if (!cancelled) setPosts(data ?? []);
      })
      .catch(() => {
        if (!cancelled) toast.error("Failed to load generated posts");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, accounts.length]);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const data = await listGeneratedPosts(workspaceId, { limit: 100 });
      setPosts(data ?? []);
    } catch {
      toast.error("Failed to load generated posts");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  if (loadingAccounts) {
    return <PageLoader label="Loading accounts..." />;
  }

  if (accounts.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[calc(100vh-10rem)] gap-3">
        <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
          <Sparkles className="w-6 h-6 text-primary" />
        </div>
        <h2 className="text-lg font-semibold">No accounts found</h2>
        <p className="text-sm text-muted-foreground">Connect a LinkedIn account to get started.</p>
      </div>
    );
  }

  const filtered = posts.filter(p => tab === "all" || p.status === tab);
  const counts: Record<string, number> = {};
  posts.forEach(p => { counts[p.status] = (counts[p.status] ?? 0) + 1; });

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Generated Posts</h1>
          <p className="text-sm text-muted-foreground">
            AI-generated posts awaiting review and approval.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <Tabs value={tab} onValueChange={v => setTab(v as typeof tab)}>
        <TabsList>
          {TABS.map(t => (
            <TabsTrigger key={t.value} value={t.value} className="gap-1.5">
              {t.label}
              {t.value !== "all" && counts[t.value] ? (
                <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] rounded-full bg-muted px-1 text-xs">
                  {counts[t.value]}
                </span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {/* List */}
      {loading ? (
        <PageLoader size="section" />
      ) : filtered.length === 0 ? (
        <Card className="p-12 text-center">
          <Zap className="size-10 mx-auto text-muted-foreground/40 mb-3" />
          <p className="font-medium">No posts found</p>
          <p className="text-sm text-muted-foreground mt-1">
            {tab === "all"
              ? "Generate posts from trending topics to see them here."
              : `No ${tab} posts.`}
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map(post => (
            <Card key={post.id} className="p-4">
              <div className="flex items-start gap-4">
                {/* Content preview */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <StatusBadge status={post.status} />
                    {post.primary_topic && (
                      <span className="text-xs bg-muted px-2 py-0.5 rounded">
                        <TrendingUp className="inline size-3 mr-0.5" />
                        {post.primary_topic}
                      </span>
                    )}
                    {post.post_type && (
                      <span className="text-xs bg-muted px-2 py-0.5 rounded">
                        {post.post_type}
                      </span>
                    )}
                    {post.generation_time_ms && (
                      <span className="text-xs text-muted-foreground">
                        <Clock className="inline size-3 mr-0.5" />
                        {formatDuration(post.generation_time_ms)}
                      </span>
                    )}
                  </div>
                  {/* whitespace-pre-wrap preserves \n\n paragraph breaks so the preview
                      looks identical to what Schedule Post renders (see ScheduledPosts.tsx:717). */}
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap line-clamp-2 break-words [overflow-wrap:anywhere]">
                    {truncate(post.content.replace(/<[^>]*>/g, " "), 200)}
                  </p>
                  <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                    {post.created_at && (
                      <span>Created {new Date(post.created_at).toLocaleDateString()}</span>
                    )}
                    {post.scheduled_for && (
                      <span className="flex items-center gap-1">
                        <Calendar className="size-3" />
                        Scheduled {new Date(post.scheduled_for).toLocaleDateString()}
                      </span>
                    )}
                    {post.linkedin_account_id && (
                      <span className="flex items-center gap-1">
                        <MessageSquare className="size-3" />
                        LinkedIn post
                      </span>
                    )}
                  </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-1 shrink-0">
                  <Button size="sm" variant="outline" onClick={() => setSelectedPost(post)}>
                    <Eye className="size-3.5 mr-1" /> View
                  </Button>
                  {(post.status === "draft" || post.status === "review") && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setRejectTarget(post)}>
                        <X className="size-3.5" />
                      </Button>
                      <Button size="sm" onClick={() => setApproveTarget(post)}>
                        <Check className="size-3.5 mr-1" /> Approve
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Dialogs */}
      {selectedPost && (
        <ViewEditDialog
          post={selectedPost}
          workspaceId={workspaceId!}
          open={!!selectedPost}
          onOpenChange={o => { if (!o) setSelectedPost(null); }}
          onSaved={load}
          onApprove={p => setApproveTarget(p)}
          onReject={p => setRejectTarget(p)}
        />
      )}
      {approveTarget && (
        <ApproveDialog
          post={approveTarget}
          workspaceId={workspaceId!}
          open={!!approveTarget}
          onOpenChange={o => { if (!o) setApproveTarget(null); }}
          onApproved={load}
        />
      )}
      {rejectTarget && (
        <RejectDialog
          post={rejectTarget}
          workspaceId={workspaceId!}
          open={!!rejectTarget}
          onOpenChange={o => { if (!o) setRejectTarget(null); }}
          onRejected={load}
        />
      )}
    </div>
  );
}
