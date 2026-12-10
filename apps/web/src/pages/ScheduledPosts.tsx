"use client";

import { useState, useEffect, useRef } from "react";
import { clsx } from "clsx";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import CharacterCount from "@tiptap/extension-character-count";
import Placeholder from "@tiptap/extension-placeholder";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Calendar as RdpCalendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import PostPreview from "@/components/posts/PostPreview";
import {
  MoreHorizontal,
  Calendar,
  List,
  Plus,
  Clock,
  Eye,
  Edit,
  X,
  Trash2,
  Filter,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Send,
  Link2,
  Image,
  Upload,
  CalendarIcon,
  Loader2,
  Link as LinkIcon,
} from "lucide-react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { accountsApi } from "@/lib/api/accounts-api";
import { feedApi, uploadPostImage } from "@/lib/api/feed-api";
import type { ScheduledPostApiResponse } from "@/lib/api/feed-api";
import type { LinkedinAccount } from "@plutomis/shared-types";
import { toast } from "sonner";
import { PageLoader } from "@/components/PageLoader";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { fmt, browserTimezone, tzOffsetMinutes, wallClockToInstant } from "@/lib/schedule-time";

// ─── Types ─────────────────────────────────────────────────────────────────────

type PostStatus = "draft" | "scheduled" | "publishing" | "published" | "failed" | "cancelled";

interface Post {
  id: string;
  text: string;
  linkedin_account_id: string;
  account_name: string;
  scheduled_time: string | null;
  status: PostStatus;
  error_message: string | null;
  external_link: string | null;
  attachments: string[] | null;
}

interface Account {
  account_id: string;
  account_name: string;
  status: string;
}

// ─── Date utilities (no external deps) ─────────────────────────────────────────

function _isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function _startOfMonth(date: Date): Date { return new Date(date.getFullYear(), date.getMonth(), 1); }
function _endOfMonth(date: Date): Date { return new Date(date.getFullYear(), date.getMonth() + 1, 0); }
function _startOfWeek(date: Date): Date { return new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay()); }
function _endOfWeek(date: Date): Date { const s = _startOfWeek(date); return new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6); }

function _eachDayOfInterval(start: Date, end: Date): Date[] {
  const days: Date[] = [];
  const cur = new Date(start);
  while (cur <= end) { days.push(new Date(cur)); cur.setDate(cur.getDate() + 1); }
  return days;
}

function _distToNow(date: Date): string {
  const diff = date.getTime() - Date.now();
  const abs = Math.abs(diff);
  const mins = Math.floor(abs / 60000);
  const hours = Math.floor(abs / 3600000);
  const days = Math.floor(abs / 86400000);
  if (mins < 60) return `${mins} min`;
  if (hours < 24) return `${hours} hr`;
  return `${days} day${days !== 1 ? "s" : ""}`;
}

// ─── Status config ─────────────────────────────────────────────────────────────

const STATUS_CONFIG: Record<PostStatus, { label: string; badge: string }> = {
  draft: {
    label: "Draft",
    badge: "bg-muted text-muted-foreground border border-border dark:bg-muted/60 dark:text-muted-foreground/70",
  },
  scheduled: {
    label: "Scheduled",
    badge: "bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-400 dark:border-blue-500/20 border border-blue-200",
  },
  publishing: {
    label: "Publishing",
    badge: "bg-yellow-50 text-yellow-700 dark:bg-yellow-500/10 dark:text-yellow-400 dark:border-yellow-500/20 border border-yellow-200",
  },
  published: {
    label: "Published",
    badge: "bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400 dark:border-green-500/20 border border-green-200",
  },
  failed: {
    label: "Failed",
    badge: "bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-400 dark:border-red-500/20 border border-red-200",
  },
  cancelled: {
    label: "Cancelled",
    badge: "bg-muted text-muted-foreground border border-border dark:bg-muted/60 dark:text-muted-foreground/70",
  },
};

// ─── Schedule Post Dialog (Agency-style) ─────────────────────────────────────────

const MAX_TEXT_LENGTH = 3000;
const MAX_IMAGES = 9;

const timeOptions: { value: string; label: string }[] = [];
for (let hour = 0; hour < 24; hour++) {
  for (let minute = 0; minute < 60; minute += 5) {
    const h = hour.toString().padStart(2, "0");
    const m = minute.toString().padStart(2, "0");
    const label = `${hour % 12 || 12}:${m} ${hour >= 12 ? "PM" : "AM"}`;
    timeOptions.push({ value: `${h}:${m}`, label });
  }
}

const timezones = [
  { value: "UTC-08:00", label: "(UTC-08:00) Pacific Time" },
  { value: "UTC-05:00", label: "(UTC-05:00) Eastern Time" },
  { value: "UTC+00:00", label: "(UTC+00:00) London, Dublin" },
  { value: "UTC+01:00", label: "(UTC+01:00) Paris, Berlin, Rome" },
  { value: "UTC+05:30", label: "(UTC+05:30) Mumbai, Kolkata, Chennai" },
  { value: "UTC+08:00", label: "(UTC+08:00) Beijing, Perth, Singapore" },
  { value: "UTC+09:00", label: "(UTC+09:00) Tokyo, Seoul" },
  { value: "UTC+10:00", label: "(UTC+10:00) Sydney, Melbourne" },
];
if (!timezones.some((t) => t.value === browserTimezone)) {
  timezones.push({ value: browserTimezone, label: `(${browserTimezone}) Your device` });
  timezones.sort((a, b) => tzOffsetMinutes(a.value) - tzOffsetMinutes(b.value));
}

function SchedulePostDialog({
  open,
  onOpenChange,
  accounts,
  editingPost,
  workspaceId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  accounts: Account[];
  editingPost?: Post | null;
  workspaceId: string;
  /** Called after a successful save so the list and calendar show it. */
  onSaved?: () => void;
}) {
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedTime, setSelectedTime] = useState("09:00");
  const [timezone, setTimezone] = useState(browserTimezone);
  const [externalLink, setExternalLink] = useState("");
  const [uploadedFiles, setUploadedFiles] = useState<Array<{ id: string; name: string; preview: string; file: File }>>([]);
  const [editorContent, setEditorContent] = useState("");
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dropZoneRef = useRef<HTMLDivElement>(null);

  const isEditing = !!editingPost;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ hardBreak: { keepMarks: false } }),
      CharacterCount.configure({ limit: MAX_TEXT_LENGTH }),
      Placeholder.configure({ placeholder: "What do you want to share?" }),
    ],
    content: "",
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none focus:outline-none min-h-[160px] p-4 text-sm leading-relaxed",
      },
    },
    onUpdate: ({ editor: e }) => {
      const text = e.getText();
      setEditorContent(text.replace(/\n{3,}/g, "\n\n"));
    },
  });

  // Load editing post data
  useEffect(() => {
    if (open && editor) {
      if (editingPost) {
        setSelectedAccountId(editingPost.linkedin_account_id);
        editor.commands.setContent(editingPost.text);
        setEditorContent(editingPost.text);
        setExternalLink(editingPost.external_link || "");
        setTimezone(browserTimezone);
        if (editingPost.scheduled_time) {
          const d = new Date(editingPost.scheduled_time);
          setSelectedDate(d);
          const h = d.getHours().toString().padStart(2, "0");
          const m = d.getMinutes().toString().padStart(2, "0");
          setSelectedTime(`${h}:${m}`);
        }
      } else {
        // Default to tomorrow for new posts
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        setSelectedDate(tomorrow);
      }
    }
  }, [open, editingPost, editor]);

  // Reset on close
  useEffect(() => {
    if (!open) {
      setSelectedAccountId("");
      setSelectedDate(null);
      setSelectedTime("09:00");
      setTimezone(browserTimezone); // the reset ran at mount and put every new post on London time
      setExternalLink("");
      setUploadedFiles([]);
      setEditorContent("");
      editor?.commands.clearContent();
    }
  }, [open, editor]);

  const handleFileSelect = (files: FileList | null) => {
    if (!files) return;
    const remaining = MAX_IMAGES - uploadedFiles.length;
    Array.from(files).slice(0, remaining).forEach((file) => {
      if (!file.type.startsWith("image/")) return;
      if (file.size > 10 * 1024 * 1024) return;
      const id = Math.random().toString(36).slice(2);
      setUploadedFiles((prev) => [
        ...prev,
        { id, name: file.name, preview: URL.createObjectURL(file), file },
      ]);
    });
  };

  const handleRemoveFile = (id: string) => {
    setUploadedFiles((prev) => {
      const f = prev.find((x) => x.id === id);
      if (f?.preview?.startsWith("blob:")) URL.revokeObjectURL(f.preview);
      return prev.filter((x) => x.id !== id);
    });
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    handleFileSelect(e.dataTransfer.files);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const getTodayInTz = (tz: string) => {
    const match = tz.match(/UTC([+-])(\d{1,2}):?(\d{2})?/);
    if (!match) return new Date();
    const sign = match[1] === "+" ? 1 : -1;
    const h = parseInt(match[2] || "0", 10);
    const min = parseInt(match[3] || "0", 10);
    const offset = sign * (h * 60 + min);
    const now = new Date();
    const utc = now.getTime() + now.getTimezoneOffset() * 60000;
    const target = new Date(utc + offset * 60000);
    return new Date(target.getFullYear(), target.getMonth(), target.getDate());
  };

  const getPreviewPost = () => {
    const account = accounts.find((a) => a.account_id === selectedAccountId);
    let scheduledDateTime: string | null = null;
    if (selectedDate && selectedTime) {
      // The preview prints this on the browser clock next to the chosen timezone's name, so it must carry
      // the wall-clock the user picked, not the real instant.
      const [hours, minutes] = selectedTime.split(":").map(Number);
      scheduledDateTime = new Date(
        selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), hours, minutes,
      ).toISOString();
    }
    return {
      text: editorContent || editor?.getText() || "",
      external_link: externalLink || null,
      attachments: uploadedFiles.length > 0 ? uploadedFiles : null,
      account,
      scheduledTime: scheduledDateTime,
      status: isEditing && editingPost ? editingPost.status : scheduledDateTime ? "scheduled" : "draft",
    };
  };

  // The picked images were only ever shown in the preview; the request carried none of them, so the post
  // went out text-only. Upload them first and send their ids. Returns undefined when there is nothing to
  // attach (an edit then leaves the post's existing attachments alone) and null after telling the user why
  // it failed.
  const uploadAttachments = async (): Promise<string[] | undefined | null> => {
    if (uploadedFiles.length === 0) return undefined;
    const ids: string[] = [];
    for (const f of uploadedFiles) {
      const { id, error } = await uploadPostImage(f.file, workspaceId);
      if (error || !id) {
        toast.error(`Couldn't upload ${f.name}`, { description: error?.message });
        return null;
      }
      ids.push(id);
    }
    return ids;
  };

  // These two used to `return` silently when the form was incomplete, so the button looked dead.
  const draftText = () => (editorContent || editor?.getText() || "").trim();

  const handleSaveDraft = async () => {
    if (!selectedAccountId) {
      toast.error("Choose which LinkedIn account this post is for.");
      return;
    }
    if (!draftText()) {
      toast.error("Write something first: the post is empty.");
      return;
    }
    setSaving(true);
    try {
      const scheduledDateTime = selectedDate ? wallClockToInstant(selectedDate, selectedTime, timezone) : null;
      const attachmentIds = await uploadAttachments();
      if (attachmentIds === null) return;

      const draftPayload = {
        ...(attachmentIds ? { attachment_file_ids: attachmentIds } : {}),
        linkedin_account_id: selectedAccountId,
        text: editorContent || editor?.getText() || "",
        scheduled_at: scheduledDateTime?.toISOString() || undefined,
        timezone,
        external_link: externalLink || undefined,
        status: "draft" as const,
      };
      // Editing must update the existing post: scheduling again created a second post and left the
      // original to be published as well.
      const { error } = editingPost
        ? await feedApi.updatePost({ post_id: editingPost.id, ...draftPayload })
        : await feedApi.schedulePost({ workspace_id: workspaceId, ...draftPayload });

      if (error) {
        toast.error("Failed to save draft: " + error.message);
        return;
      }

      toast.success("Draft saved");
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      console.error("[SchedulePostDialog] Error saving draft:", err);
      toast.error("Failed to save draft");
    } finally {
      setSaving(false);
    }
  };

  const handleSchedule = async () => {
    if (!selectedAccountId) {
      toast.error("Choose which LinkedIn account this post is for.");
      return;
    }
    if (!draftText()) {
      toast.error("Write something first: the post is empty.");
      return;
    }
    if (!selectedDate || !selectedTime) {
      toast.error("Pick a date and time to publish.");
      return;
    }
    setSaving(true);
    try {
      const scheduledDateTime = wallClockToInstant(selectedDate, selectedTime, timezone);
      const attachmentIds = await uploadAttachments();
      if (attachmentIds === null) return;

      const schedulePayload = {
        ...(attachmentIds ? { attachment_file_ids: attachmentIds } : {}),
        linkedin_account_id: selectedAccountId,
        text: editorContent || editor?.getText() || "",
        scheduled_at: scheduledDateTime.toISOString(),
        timezone,
        external_link: externalLink || undefined,
        status: "scheduled" as const,
      };
      const { error } = editingPost
        ? await feedApi.updatePost({ post_id: editingPost.id, ...schedulePayload })
        : await feedApi.schedulePost({ workspace_id: workspaceId, ...schedulePayload });

      if (error) {
        toast.error("Failed to schedule post: " + error.message);
        return;
      }

      toast.success(editingPost ? "Post updated" : "Post scheduled");
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      console.error("[SchedulePostDialog] Error scheduling post:", err);
      toast.error("Failed to schedule post");
    } finally {
      setSaving(false);
    }
  };

  const selectedAccount = accounts.find((a) => a.account_id === selectedAccountId);
  const previewPost = getPreviewPost();
  const characterCount = editor?.storage.characterCount?.characters?.() ?? 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl max-h-[90vh] p-0 flex flex-col overflow-hidden rounded-xl">
        {/* Accent strip */}
        <div className="h-[2px] bg-primary/10 dark:bg-primary/20 rounded-t-xl shrink-0" />

        {/* Card-style header */}
        <DialogHeader className="px-6 pt-5 pb-4 border-b shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary/10 dark:bg-primary/20 flex items-center justify-center">
              <Send className="w-3.5 h-3.5 text-primary" />
            </div>
            <DialogTitle className="text-base font-semibold">
              {isEditing ? "Edit Post" : "Schedule LinkedIn Post"}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs text-muted-foreground mt-1">
            {isEditing
              ? "Edit your post or update the schedule"
              : "Create and schedule a post to be published on LinkedIn"}
          </DialogDescription>
        </DialogHeader>

        {/* Two-column body */}
        <div className="grid grid-cols-2 gap-0 flex-1 min-h-0 overflow-hidden">
          {/* Left: Form */}
          <div className="p-5 overflow-y-auto border-r space-y-5">
            {/* Account Selection */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-muted-foreground">LinkedIn Account *</Label>
              <Select value={selectedAccountId} onValueChange={setSelectedAccountId}>
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue placeholder="Select an account" />
                </SelectTrigger>
                <SelectContent>
                  {accounts
                    .filter((a) => a.status === "active")
                    .map((account) => (
                      <SelectItem key={account.account_id} value={account.account_id}>
                        {account.account_name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            {/* Content Editor */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-muted-foreground">Post Content *</Label>
                <span className={clsx(
                  "text-[11px]",
                  characterCount > MAX_TEXT_LENGTH * 0.9
                    ? characterCount >= MAX_TEXT_LENGTH
                      ? "text-red-500 font-medium"
                      : "text-amber-500"
                    : "text-muted-foreground"
                )}>
                  {characterCount} / {MAX_TEXT_LENGTH}
                </span>
              </div>
              <div className="border border-border rounded-lg overflow-hidden bg-background">
                <EditorContent editor={editor} />
              </div>
            </div>

            {/* External Link */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-muted-foreground">External Link (Optional)</Label>
              <div className="flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-muted-foreground shrink-0" />
                <Input
                  type="url"
                  placeholder="https://example.com"
                  value={externalLink}
                  onChange={(e) => setExternalLink(e.target.value)}
                  className="h-9 text-sm"
                />
              </div>
            </div>

            {/* Image Upload */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-muted-foreground">Images (Optional, max {MAX_IMAGES})</Label>
              <div
                ref={dropZoneRef}
                onDrop={handleDrop}
                onDragOver={handleDragOver}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-border dark:border-border/70 rounded-lg p-5 text-center cursor-pointer hover:border-primary/50 dark:hover:border-primary/40 transition-colors"
              >
                <Upload className="w-6 h-6 mx-auto mb-2 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Drag & drop images or click to select</p>
                <p className="text-[10px] text-muted-foreground/60 mt-1">Max {MAX_IMAGES} images, 10MB each</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => handleFileSelect(e.target.files)}
                />
              </div>
              {uploadedFiles.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {uploadedFiles.map((file) => (
                    <div key={file.id} className="relative group">
                      <img
                        src={file.preview}
                        alt={file.name}
                        className="w-full h-20 object-cover rounded-lg border border-border"
                      />
                      <button
                        onClick={() => handleRemoveFile(file.id)}
                        className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-xs"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Schedule */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label className="text-xs font-semibold text-muted-foreground">Date {!isEditing && "*"}</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" className="w-full justify-start h-9 text-sm font-normal">
                      <CalendarIcon className="w-4 h-4 mr-2 text-muted-foreground" />
                      {selectedDate
                        ? fmt(selectedDate, "MMM d, yyyy")
                        : "Select date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <RdpCalendar
                      mode="single"
                      selected={selectedDate ?? undefined}
                      onSelect={(d) => d && setSelectedDate(d)}
                      disabled={(date) => date < getTodayInTz(timezone)}
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-semibold text-muted-foreground">Time {!isEditing && "*"}</Label>
                <Select value={selectedTime} onValueChange={setSelectedTime}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-60">
                    {timeOptions.map((t) => (
                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Timezone */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-muted-foreground">Timezone</Label>
              <Select value={timezone} onValueChange={setTimezone}>
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-60">
                  {timezones.map((tz) => (
                    <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Right: Live Preview */}
          <div className="p-5 bg-muted/20 dark:bg-muted/10 overflow-y-auto">
            {selectedAccount ? (
              <PostPreview
                post={previewPost}
                account={selectedAccount}
                scheduledTime={previewPost.scheduledTime}
                timezone={timezone}
              />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-center">
                <div className="w-12 h-12 rounded-full bg-muted/50 flex items-center justify-center mb-3">
                  <Eye className="w-5 h-5 text-muted-foreground/40" />
                </div>
                <p className="text-sm font-medium text-muted-foreground">Select an account</p>
                <p className="text-xs text-muted-foreground/60 mt-1">to see the post preview</p>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <DialogFooter className="px-6 py-4 border-t bg-background shrink-0">
          <div className="flex items-center justify-end w-full gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSaveDraft}
              disabled={saving}
            >
              {saving ? (
                <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Saving...</>
              ) : isEditing ? "Save Draft" : "Save Draft"}
            </Button>
            <Button
              size="sm"
              onClick={handleSchedule}
              disabled={saving}
              className="min-w-[130px]"
            >
              {saving ? (
                <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Scheduling...</>
              ) : isEditing ? "Update Schedule" : "Schedule Post"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Post view dialog ─────────────────────────────────────────────────────────

function PostViewDialog({
  post,
  accounts,
  onOpenChange,
}: {
  post: Post | null;
  accounts: Account[];
  onOpenChange: (v: boolean) => void;
}) {
  if (!post) return null;
  const account = accounts.find((a) => a.account_id === post.linkedin_account_id);
  const status = STATUS_CONFIG[post.status];
  const scheduledTime = post.scheduled_time ? new Date(post.scheduled_time) : null;

  return (
    <Dialog open={!!post} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0 overflow-hidden rounded-xl">
        {/* Accent strip */}
        <div className="h-[2px] bg-primary/10 dark:bg-primary/20 rounded-t-xl" />
        {/* Card-style header */}
        <div className="flex items-center justify-between px-5 pt-4 pb-3">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary/10 dark:bg-primary/20 flex items-center justify-center">
              <Eye className="w-3.5 h-3.5 text-primary" />
            </div>
            <h2 className="text-sm font-semibold">Post Details</h2>
          </div>
          <Badge className={status.badge}>{status.label}</Badge>
        </div>
        {/* Body */}
        <div className="px-5 pb-5 space-y-4">
          <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/40 dark:bg-muted/30">
            <PersonAvatar name={account?.account_name} src={(account as any)?.profile_picture_url} className="size-10" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold">{account?.account_name || "Unknown Account"}</p>
              {scheduledTime && (
                <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  {fmt(scheduledTime, "EEEE, MMM d")} at {fmt(scheduledTime, "h:mm a")}
                </p>
              )}
            </div>
          </div>
          <div>
            <p className="text-sm leading-relaxed whitespace-pre-wrap">{post.text}</p>
          </div>
          {post.external_link && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/30 dark:bg-muted/20 rounded-lg px-3 py-2">
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{post.external_link}</span>
            </div>
          )}
          {post.attachments && post.attachments.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Image className="w-3.5 h-3.5" />
              <span>{post.attachments.length} image{post.attachments.length > 1 ? "s" : ""} attached</span>
            </div>
          )}
          {post.error_message && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 rounded-lg px-3 py-2.5">
              <span className="font-semibold">Error: </span>{post.error_message}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Posts table ──────────────────────────────────────────────────────────────

function PostsTable({
  posts,
  accounts,
  onView,
  onEdit,
  onCancel,
  onDelete,
}: {
  posts: Post[];
  accounts: Account[];
  onView: (p: Post) => void;
  onEdit: (p: Post) => void;
  onCancel: (p: Post) => void;
  onDelete: (p: Post) => void;
}) {
  const getAccountName = (accountId: string) => {
    const account = accounts.find((a) => a.account_id === accountId);
    return account?.account_name || "Unknown Account";
  };

  const getTimeRemaining = (scheduledTime: string) => {
    const scheduled = new Date(scheduledTime);
    const now = new Date();
    if (scheduled <= now) return "Due now";
    return `in ${_distToNow(scheduled)}`;
  };

  if (!posts || posts.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <Calendar className="w-10 h-10 text-muted-foreground/30 mb-3" />
        <p className="text-sm font-medium text-muted-foreground">No scheduled posts</p>
        <p className="text-xs text-muted-foreground/60 mt-1">
          Schedule your first LinkedIn post to get started
        </p>
      </div>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Account</TableHead>
          <TableHead>Content Preview</TableHead>
          <TableHead>Scheduled Time</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {posts.map((post) => {
          const status = STATUS_CONFIG[post.status];
          const scheduledTime = post.scheduled_time ? new Date(post.scheduled_time) : null;
          const isPastDue =
            scheduledTime && scheduledTime <= new Date() && post.status === "scheduled";
          const isDraft = post.status === "draft";

          return (
            <TableRow key={post.id} className="hover:bg-muted/30 dark:hover:bg-muted/20 transition-colors">
              <TableCell className="font-medium text-sm">
                {getAccountName(post.linkedin_account_id)}
              </TableCell>
              <TableCell>
                <div className="max-w-md">
                  <p className="text-sm text-foreground line-clamp-2">
                    {post.text}
                  </p>
                  {post.external_link && (
                    <span className="text-[10px] text-muted-foreground mt-1 inline-block">
                      🔗 Link attached
                    </span>
                  )}
                  {post.attachments && (
                    <span className="text-[10px] text-muted-foreground mt-1 ml-2 inline-block">
                      📷 Image attached
                    </span>
                  )}
                </div>
              </TableCell>
              <TableCell>
                {scheduledTime ? (
                  <div className="text-sm">
                    <div className="text-foreground">
                      {fmt(scheduledTime, "MMM d, yyyy")}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {fmt(scheduledTime, "h:mm a")}
                    </div>
                    {post.status === "scheduled" && (
                      <div
                        className={clsx(
                          "text-[11px] mt-0.5",
                          isPastDue ? "text-red-500 dark:text-red-400 font-medium" : "text-muted-foreground"
                        )}
                      >
                        {getTimeRemaining(post.scheduled_time!)}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-sm text-muted-foreground">Not scheduled</div>
                )}
              </TableCell>
              <TableCell>
                <Badge className={status.badge}>{status.label}</Badge>
                {post.status === "failed" && post.error_message && (
                  <div
                    className="text-[10px] text-red-500 dark:text-red-400 mt-1 max-w-xs truncate"
                    title={post.error_message}
                  >
                    {post.error_message}
                  </div>
                )}
              </TableCell>
              <TableCell className="text-right">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
                      <MoreHorizontal className="w-4 h-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {onEdit && (isDraft || post.status === "scheduled") && (
                      <DropdownMenuItem onClick={() => onEdit(post)}>
                        <Edit className="w-4 h-4 mr-2" />
                        Edit
                      </DropdownMenuItem>
                    )}
                    {onView && (
                      <DropdownMenuItem onClick={() => onView(post)}>
                        <Eye className="w-4 h-4 mr-2" />
                        View Details
                      </DropdownMenuItem>
                    )}
                    <div className="my-1 border-t border-border" />
                    {onCancel &&
                      (post.status === "scheduled" || post.status === "publishing") && (
                        <DropdownMenuItem
                          onClick={() => onCancel(post)}
                          className="text-red-500 dark:text-red-400 focus:text-red-500 dark:focus:text-red-400 focus:bg-red-50 dark:focus:bg-red-500/10"
                        >
                          <X className="w-4 h-4 mr-2" />
                          Cancel Post
                        </DropdownMenuItem>
                      )}
                    {onDelete &&
                      (isDraft || post.status === "cancelled" || post.status === "failed") && (
                        <DropdownMenuItem
                          onClick={() => onDelete(post)}
                          className="text-red-500 dark:text-red-400 focus:text-red-500 dark:focus:text-red-400 focus:bg-red-50 dark:focus:bg-red-500/10"
                        >
                          <Trash2 className="w-4 h-4 mr-2" />
                          Delete Post
                        </DropdownMenuItem>
                      )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

// ─── Calendar view ────────────────────────────────────────────────────────────

function PostsCalendar({
  posts,
  accounts,
  onDateClick,
  onView,
  onEdit,
  onCancel,
  onDelete,
}: {
  posts: Post[];
  accounts: Account[];
  onDateClick: (d: Date) => void;
  onView: (p: Post) => void;
  onEdit: (p: Post) => void;
  onCancel: (p: Post) => void;
  onDelete: (p: Post) => void;
}) {
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);

  const postsByDate: Record<string, Post[]> = {};
  posts.forEach((post) => {
    if (post.scheduled_time) {
      const date = new Date(post.scheduled_time);
      const dateKey = fmt(date, "yyyy-MM-dd");
      if (!postsByDate[dateKey]) postsByDate[dateKey] = [];
      postsByDate[dateKey].push(post);
    }
  });

  const getAccountName = (accountId: string) => {
    const account = accounts.find((a) => a.account_id === accountId);
    return account?.account_name || "Unknown";
  };

  const getPostsForDate = (date: Date) => {
    const dateKey = fmt(date, "yyyy-MM-dd");
    return postsByDate[dateKey] || [];
  };

  const selectedDatePosts = selectedDate ? getPostsForDate(selectedDate) : [];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      {/* Calendar grid */}
      <div className="lg:col-span-2">
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Calendar className="w-4 h-4 text-muted-foreground" />
                {fmt(currentMonth, "MMMM yyyy")}
              </CardTitle>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() =>
                    setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1))
                  }
                >
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => setCurrentMonth(new Date())}
                >
                  Today
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() =>
                    setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1))
                  }
                >
                  <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="border rounded-lg p-3">
              <div className="grid grid-cols-7 gap-1 mb-2">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                  <div
                    key={day}
                    className="text-center text-[11px] font-medium text-muted-foreground py-1.5"
                  >
                    {day}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1">
                {_eachDayOfInterval(
                  _startOfWeek(_startOfMonth(currentMonth)),
                  _endOfWeek(_endOfMonth(currentMonth))
                ).map((date) => {
                  const dayPosts = getPostsForDate(date);
                  const isToday = _isSameDay(date, new Date());
                  const isSelected = selectedDate ? _isSameDay(date, selectedDate) : false;
                  const isCurrentMonth = date.getMonth() === currentMonth.getMonth();
                  const today = new Date();
                  today.setHours(0, 0, 0, 0);
                  const dateOnly = new Date(date);
                  dateOnly.setHours(0, 0, 0, 0);
                  const isPast = dateOnly < today;

                  return (
                    <div
                      key={date.toISOString()}
                      className={clsx(
                        "relative min-h-[80px] p-1 border rounded transition-colors",
                        !isCurrentMonth && "opacity-30",
                        isPast && !isToday && "opacity-50 cursor-not-allowed",
                        !isPast && "hover:bg-muted/40 dark:hover:bg-muted/30 cursor-pointer",
                        isToday && "bg-primary/10 border-primary/30 dark:bg-primary/10",
                        isSelected && "ring-2 ring-primary ring-offset-1 dark:ring-offset-0"
                      )}
                      onClick={() => !isPast && setSelectedDate(date)}
                    >
                      <div
                        className={clsx(
                          "text-[11px] font-medium mb-1 px-1",
                          isToday && "text-primary font-bold"
                        )}
                      >
                        {fmt(date, "d")}
                      </div>
                      <div className="space-y-0.5">
                        {dayPosts.slice(0, 2).map((post) => {
                          const status = STATUS_CONFIG[post.status];
                          return (
                            <div
                              key={post.id}
                              className={clsx(
                                "text-[9px] px-1 py-0.5 rounded truncate",
                                status.badge
                              )}
                              title={`${getAccountName(post.linkedin_account_id)} - ${post.text}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDate(date);
                              }}
                            >
                              {post.scheduled_time && fmt(new Date(post.scheduled_time), "h:mm")}{" "}
                              {getAccountName(post.linkedin_account_id).split(" ")[0]}
                            </div>
                          );
                        })}
                        {dayPosts.length > 2 && (
                          <div className="text-[9px] text-muted-foreground px-1">
                            +{dayPosts.length - 2} more
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Selected date sidebar */}
      <div>
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">
              {selectedDate ? fmt(selectedDate, "EEEE, MMM d") : "Select a date"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {selectedDate ? (
              <>
                {selectedDatePosts.length > 0 ? (
                  <div className="space-y-3 mb-4">
                    {selectedDatePosts.map((post) => {
                      const status = STATUS_CONFIG[post.status];
                      const scheduledTime = post.scheduled_time ? new Date(post.scheduled_time) : null;
                      const isDraft = post.status === "draft";

                      return (
                        <div
                          key={post.id}
                          className="p-3 border border-border/60 dark:border-border/40 rounded-lg hover:bg-muted/30 dark:hover:bg-muted/20 transition-colors"
                        >
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-1 flex-wrap">
                                <Badge className={status.badge}>{status.label}</Badge>
                                {scheduledTime && (
                                  <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                                    <Clock className="w-3 h-3" />
                                    {fmt(scheduledTime, "h:mm a")}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs font-medium text-foreground mb-1">
                                {getAccountName(post.linkedin_account_id)}
                              </div>
                              <p className="text-[11px] text-muted-foreground line-clamp-2 leading-relaxed">
                                {post.text}
                              </p>
                            </div>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" className="h-6 w-6 p-0 shrink-0">
                                  <MoreHorizontal className="w-3.5 h-3.5" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {onView && (
                                  <DropdownMenuItem onClick={() => onView(post)}>
                                    <Eye className="w-4 h-4 mr-2" />
                                    View
                                  </DropdownMenuItem>
                                )}
                                {onEdit && (isDraft || post.status === "scheduled") && (
                                  <DropdownMenuItem onClick={() => onEdit(post)}>
                                    <Edit className="w-4 h-4 mr-2" />
                                    Edit
                                  </DropdownMenuItem>
                                )}
                                {onCancel && (post.status === "scheduled" || post.status === "publishing") && (
                                  <DropdownMenuItem
                                    onClick={() => onCancel(post)}
                                    className="text-red-500 dark:text-red-400"
                                  >
                                    <X className="w-4 h-4 mr-2" />
                                    Cancel
                                  </DropdownMenuItem>
                                )}
                                {onDelete && (isDraft || post.status === "cancelled" || post.status === "failed") && (
                                  <DropdownMenuItem
                                    onClick={() => onDelete(post)}
                                    className="text-red-500 dark:text-red-400"
                                  >
                                    <Trash2 className="w-4 h-4 mr-2" />
                                    Delete
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground mb-4 text-center py-4">
                    No posts scheduled for this date
                  </p>
                )}

                <div className={clsx(
                  "pt-3",
                  selectedDatePosts.length > 0 && "border-t border-border"
                )}>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full gap-1.5"
                    onClick={() => onDateClick(selectedDate)}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {selectedDatePosts.length > 0 ? "Add Another Post" : "Schedule Post"}
                  </Button>
                </div>
              </>
            ) : (
              <div className="text-center py-8">
                <Calendar className="w-8 h-8 mx-auto text-muted-foreground/30 mb-2" />
                <p className="text-xs text-muted-foreground">
                  Click on a date to view or schedule posts
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function ScheduledPostsPage() {
  const { workspaceId } = useWorkspace();

  const [posts, setPosts] = useState<Post[]>([]);
  const [linkedinAccounts, setLinkedinAccounts] = useState<LinkedinAccount[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
  const [filters, setFilters] = useState({ account: "all", status: "all" });
  const [showDialog, setShowDialog] = useState(false);
  const [selectedPost, setSelectedPost] = useState<Post | null>(null);
  const [_editingPost, setEditingPost] = useState<Post | null>(null);

  // Map LinkedIn accounts to the local Account type
  const accounts: Account[] = linkedinAccounts.map((acc: any) => ({
    account_id: acc.id,
    account_name: acc.name || acc.linkedinEmail || "LinkedIn Account",
    status: acc.status === "active" ? "active" : "inactive",
  }));

  // Load data from API
  useEffect(() => {
    loadData();
  }, [workspaceId]);

  const loadData = async () => {
    if (!workspaceId) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    try {
      // Load LinkedIn accounts
      const { data: accountsData, error: accountsError } = await accountsApi.listLinkedInAccounts({
        workspace_id: workspaceId,
      });

      if (accountsError) {
        toast.error("Failed to load LinkedIn accounts");
      }

      // Load scheduled posts
      const { data: postsData, error: postsError } = await feedApi.listScheduledPosts({
        workspace_id: workspaceId,
        limit: 100,
      });

      if (postsError) {
        toast.error("Failed to load posts");
      }

      setLinkedinAccounts(accountsData || []);

      // Map posts to local Post type
      const mappedPosts: Post[] = (postsData?.posts || []).map((p: ScheduledPostApiResponse) => ({
        id: p.id || p.$id,
        text: p.text || "",
        linkedin_account_id: p.linkedin_account_id || "",
        account_name: accountsData?.find((a: any) => a.id === p.linkedin_account_id)?.name || "Unknown",
        scheduled_time: p.scheduled_time || null,
        status: (p.status || "scheduled") as PostStatus,
        error_message: p.error_message || null,
        external_link: p.external_link || null,
        attachments: p.attachments ? JSON.parse(p.attachments) : null,
      }));

      setPosts(mappedPosts);
    } catch (err) {
      console.error("[ScheduledPosts] Error loading data:", err);
      toast.error("Failed to load data");
    } finally {
      setIsLoading(false);
    }
  };

  const activeAccounts = accounts.filter((a) => a.status === "active");

  const filteredPosts = posts.filter((p) => {
    if (filters.account !== "all" && p.linkedin_account_id !== filters.account) return false;
    if (filters.status !== "all" && p.status !== filters.status) return false;
    return true;
  });

  const handleCancel = async (post: Post) => {
    try {
      const { error } = await feedApi.cancelPost(post.id);
      if (error) {
        toast.error("Failed to cancel post: " + error.message);
        return;
      }
      setPosts((prev) =>
        prev.map((p) => (p.id === post.id ? { ...p, status: "cancelled" as PostStatus } : p))
      );
      toast.success("Post cancelled");
    } catch (err) {
      console.error("[ScheduledPosts] Error cancelling post:", err);
      toast.error("Failed to cancel post");
    }
  };

  const handleDelete = async (post: Post) => {
    try {
      const { error } = await feedApi.updatePost({ post_id: post.id, status: "cancelled" });
      if (error) {
        toast.error("Failed to delete post: " + error.message);
        return;
      }
      setPosts((prev) => prev.filter((p) => p.id !== post.id));
      toast.success("Post deleted");
    } catch (err) {
      console.error("[ScheduledPosts] Error deleting post:", err);
      toast.error("Failed to delete post");
    }
  };

  const handleView = (post: Post) => setSelectedPost(post);

  const handleEdit = (post: Post) => {
    setEditingPost(post);
    setShowDialog(true);
  };

  const handleDateClick = (_date: Date) => {
    setEditingPost(null);
    setShowDialog(true);
  };

  if (isLoading) {
    return <PageLoader />;
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Scheduled Posts</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Schedule and manage your LinkedIn posts
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Tabs value={viewMode} onValueChange={(v) => setViewMode(v as "list" | "calendar")}>
            <TabsList>
              <TabsTrigger value="list">
                <List className="w-4 h-4 mr-1.5" />
                List
              </TabsTrigger>
              <TabsTrigger value="calendar">
                <CalendarDays className="w-4 h-4 mr-1.5" />
                Calendar
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <Button
            onClick={() => { setEditingPost(null); setShowDialog(true); }}
            disabled={activeAccounts.length === 0}
            size="sm"
          >
            <Plus className="w-4 h-4 mr-1.5" />
            Schedule New Post
          </Button>
        </div>
      </div>

      {/* No active accounts */}
      {activeAccounts.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center">
            <Calendar className="w-10 h-10 mx-auto mb-3 text-muted-foreground/40" />
            <h3 className="text-sm font-semibold mb-1">No Active Accounts</h3>
            <p className="text-xs text-muted-foreground">
              You need at least one active LinkedIn account to schedule posts
            </p>
          </CardContent>
        </Card>
      )}

      {/* Filters */}
      {activeAccounts.length > 0 && (
        <>
          <Card>
            <div className="h-[2px] bg-primary/10 rounded-t-xl" />
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Filter className="w-4 h-4 text-muted-foreground" />
                Filters
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground">Account</label>
                  <Select
                    value={filters.account}
                    onValueChange={(value) => setFilters({ ...filters, account: value })}
                  >
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All accounts</SelectItem>
                      {activeAccounts.map((account) => (
                        <SelectItem key={account.account_id} value={account.account_id}>
                          {account.account_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground">Status</label>
                  <Select
                    value={filters.status}
                    onValueChange={(value) => setFilters({ ...filters, status: value })}
                  >
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All statuses</SelectItem>
                      <SelectItem value="draft">Draft</SelectItem>
                      <SelectItem value="scheduled">Scheduled</SelectItem>
                      <SelectItem value="publishing">Publishing</SelectItem>
                      <SelectItem value="published">Published</SelectItem>
                      <SelectItem value="failed">Failed</SelectItem>
                      <SelectItem value="cancelled">Cancelled</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Content */}
          {viewMode === "list" ? (
            <Card>
              <div className="h-[2px] bg-primary/10 rounded-t-xl" />
              <CardContent className="p-0">
                <PostsTable
                  posts={filteredPosts}
                  accounts={accounts}
                  onCancel={handleCancel}
                  onView={handleView}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                />
              </CardContent>
            </Card>
          ) : (
            <PostsCalendar
              posts={filteredPosts}
              accounts={accounts}
              onDateClick={handleDateClick}
              onView={handleView}
              onEdit={handleEdit}
              onCancel={handleCancel}
              onDelete={handleDelete}
            />
          )}
        </>
      )}

      {/* Schedule dialog */}
      <SchedulePostDialog
        open={showDialog}
        onOpenChange={(v) => { setShowDialog(v); if (!v) setEditingPost(null); }}
        accounts={activeAccounts}
        editingPost={_editingPost}
        workspaceId={workspaceId!}
        onSaved={loadData}
      />

      {/* View dialog */}
      <PostViewDialog
        post={selectedPost}
        accounts={accounts}
        onOpenChange={(v) => { if (!v) setSelectedPost(null); }}
      />
    </div>
  );
}
