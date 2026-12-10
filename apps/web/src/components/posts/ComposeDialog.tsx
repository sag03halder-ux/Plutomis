"use client";

/**
 * ComposeDialog — replaces NewPostDialog. The full AI-assisted compose
 * experience for LinkedIn posts.
 *
 * Layout: write pane | live preview, with one publish-settings strip
 * underneath. Three jobs, one dialog:
 *   - Generate: enter a topic (and a tone), hit "Generate". Hook formula,
 *     goal and length sit under "More options", on Auto by default.
 *     AI drafts into the TipTap editor.
 *   - Edit: AI-assist toolbar (selection-based + document-level) inside
 *     the editor. Both surfaces call /api/v1/ai/generate (aiApi.editText);
 *     the server adds the writing rules it reads from the post-generation
 *     skill files.
 *   - Schedule: same flow as NewPostDialog — pick account, datetime,
 *     timezone, external link. Save as draft or schedule.
 *   - Images: up to 9, uploaded to R2 as they are picked (PostImages.tsx);
 *     saving sends their file ids as attachment_file_ids.
 *
 * On "Save as Draft" / "Schedule Post", the content goes through
 * feedApi.schedulePost (manual path) so the post is owned by the
 * caller. The trend-generated path is separate (RefineDialog).
 */

import { isCreditsExhaustedMessage } from "@/lib/credits-exhausted";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import CharacterCount from "@tiptap/extension-character-count";
import Placeholder from "@tiptap/extension-placeholder";
import { Calendar as RdpCalendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import PostPreview from "@/components/posts/PostPreview";
import { PostImagesField, usePostImages } from "@/components/posts/PostImages";
import { HookFormulaPicker } from "@/components/posts/HookFormulaPicker";
import {
  AIToolbar,
  DocumentAIToolbar,
  skillsFor,
  type AIAction,
} from "@/components/posts/AIToolbar";
import { feedApi } from "@/lib/api/feed-api";
import { aiApi, type PostOptions } from "@/lib/api/ai-api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { UnifiedPost } from "@/components/posts/post-model";
import { composeTimezoneDefault } from "@/components/posts/workspace-timezone";
import type { LinkedinAccount } from "@plutomis/shared-types";
import {
  Calendar as CalendarIcon,
  ChevronDown,
  Link as LinkIcon,
  Loader2,
  Send,
  Sparkles,
} from "lucide-react";

const TIMEZONES = [
  { value: "UTC-08:00", label: "(UTC-08:00) Pacific Time" },
  { value: "UTC-05:00", label: "(UTC-05:00) Eastern Time" },
  { value: "UTC+00:00", label: "(UTC+00:00) London, Dublin" },
  { value: "UTC+01:00", label: "(UTC+01:00) Paris, Berlin, Rome" },
  { value: "UTC+05:30", label: "(UTC+05:30) Mumbai, Kolkata, Chennai" },
  { value: "UTC+08:00", label: "(UTC+08:00) Beijing, Singapore" },
  { value: "UTC+09:00", label: "(UTC+09:00) Tokyo, Seoul" },
  { value: "UTC+10:00", label: "(UTC+10:00) Sydney, Melbourne" },
];

const TIME_OPTIONS: { value: string; label: string }[] = [];
for (let h = 0; h < 24; h++) {
  for (let m = 0; m < 60; m += 5) {
    const hh = String(h).padStart(2, "0");
    const mm = String(m).padStart(2, "0");
    TIME_OPTIONS.push({
      value: `${hh}:${mm}`,
      label: `${h % 12 || 12}:${mm} ${h >= 12 ? "PM" : "AM"}`,
    });
  }
}

const TONES = [
  { value: "conversational", label: "Conversational" },
  { value: "professional", label: "Professional" },
  { value: "casual", label: "Casual" },
  { value: "authoritative", label: "Authoritative" },
  { value: "humorous", label: "Humorous" },
];

const GOAL_LABELS: Record<string, string> = {
  comments: "Earn comments",
  reposts: "Earn reposts",
  likes: "Earn likes",
  saves: "Earn saves",
};

function fmtDate(d: Date) {
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

interface ComposeDialogProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  accounts: LinkedinAccount[];
  workspaceId: string;
  /** Called after a post is created or an edit is saved. */
  onCreated: () => void;
  /** When set, the dialog edits this manual post instead of creating one. */
  post?: UnifiedPost | null;
  /** The workspace's saved time zone (Content > Settings). A new post starts on its offset when the list has it, else on UTC+00:00. */
  workspaceTimezone?: string | null;
}

/** The time zone a new post starts on (an edited post keeps its own). */
export const composeDefaultTimezone = (workspaceTimezone: string | null | undefined, at: Date = new Date()) =>
  composeTimezoneDefault(workspaceTimezone ?? null, TIMEZONES, "UTC+00:00", at);

/** What the post-generated toast says: the hook formula by its plain name, never its F code. */
export const draftedToast = (formula: { name: string } | null | undefined) =>
  formula?.name ? `Drafted as a "${formula.name}" post. Keep editing or refine below.` : "Draft generated. Keep editing or refine below.";

const pad2 = (n: number) => String(n).padStart(2, "0");

export function ComposeDialog({
  open, onOpenChange, accounts, workspaceId, onCreated, post = null, workspaceTimezone = null,
}: ComposeDialogProps) {
  const isEdit = !!post;
  // ── Setup state
  const [topic, setTopic] = useState("");
  const [formulaCode, setFormulaCode] = useState<string | null>(null);
  const [tone, setTone] = useState("conversational");
  const [goal, setGoal] = useState("auto");
  const [length, setLength] = useState<"short" | "medium" | "long">("medium");
  const [options, setOptions] = useState<PostOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [aiOpen, setAiOpen] = useState(true);
  // Hook formula, goal and length: expert options, folded away and on Auto until someone opens them.
  const [moreOpen, setMoreOpen] = useState(false);

  // ── Schedule state
  const [accountId, setAccountId] = useState("");
  const [date, setDate] = useState<Date | null>(null);
  const [time, setTime] = useState("09:00");
  const [timezone, setTimezone] = useState("UTC+00:00");
  const [externalLink, setExternalLink] = useState("");
  const [saving, setSaving] = useState(false);

  const [aiBusy, setAiBusy] = useState(false);
  const postImages = usePostImages(workspaceId);

  // ── Editor
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ hardBreak: { keepMarks: false } }),
      CharacterCount.configure({ limit: 3000 }),
      Placeholder.configure({
        placeholder:
          "Start with a hook formula + topic, or write directly. AI assist appears when you select text.",
      }),
    ],
    content: "",
    // The word count, preview, hint and Save buttons all derive from the editor
    // text during render, so content set programmatically (prefill, AI draft)
    // must trigger a re-render.
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none focus:outline-none min-h-[220px] px-4 py-3.5 text-[15px] leading-relaxed [&_p]:mb-4 [&_p:last-child]:mb-0",
      },
    },
  });

  // Reset (create) or prefill (edit) when opening
  useEffect(() => {
    if (!open) return;
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const active = accounts.find((a: any) => a.status === "active");
    setTopic("");
    setFormulaCode(null);
    setTone("conversational");
    setGoal("auto");
    setLength("medium");
    setMoreOpen(false);

    if (post) {
      // Dates are entered as browser-local time on create, so read them back the same way.
      const when = post.scheduledFor ? new Date(post.scheduledFor) : tomorrow;
      setDate(when);
      setTime(post.scheduledFor ? `${pad2(when.getHours())}:${pad2(when.getMinutes())}` : "09:00");
      setTimezone(post.timezone || "UTC+00:00");
      setExternalLink(post.externalLink ?? "");
      setAccountId(post.linkedinAccountId ?? (active as any)?.id ?? "");
      setAiOpen(false);
      postImages.reset(post.attachments);
      setTimeout(() => editor?.commands.setContent(textToParagraphs(post.content)), 50);
    } else {
      setDate(tomorrow);
      setTime("09:00");
      setTimezone(composeDefaultTimezone(workspaceTimezone, tomorrow));
      setExternalLink("");
      setAiOpen(true);
      setAccountId((active as any)?.id ?? "");
      postImages.reset(null);
      // Clear editor after mount
      setTimeout(() => editor?.commands.clearContent(), 50);
    }
    // `post` is keyed by id: a background list refresh must not wipe in-progress edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, accounts, editor, post?.id, workspaceTimezone]);

  // An edited post may carry a time/timezone the pickers don't list (e.g. 11:14 PM).
  const timeOptions = useMemo(
    () =>
      TIME_OPTIONS.some((t) => t.value === time)
        ? TIME_OPTIONS
        : [...TIME_OPTIONS, { value: time, label: time }].sort((a, b) => a.value.localeCompare(b.value)),
    [time],
  );
  const timezoneOptions = useMemo(
    () =>
      TIMEZONES.some((t) => t.value === timezone)
        ? TIMEZONES
        : [...TIMEZONES, { value: timezone, label: timezone }],
    [timezone],
  );

  const handleClose = () => {
    if (!saving && !generating && !aiBusy) onOpenChange(false);
  };

  const selectedFormula = useMemo(
    () => options?.formulas.find((f) => f.code === formulaCode) ?? null,
    [options, formulaCode]
  );

  // The post types come from the server (read from the skill files), so this list
  // and the agent's are the same. Loaded once, when the dialog first opens.
  useEffect(() => {
    if (!open || options) return;
    let cancelled = false;
    aiApi.postOptions().then(({ data, error }) => {
      if (cancelled) return;
      if (data) { setOptions(data); setOptionsError(null); }
      else setOptionsError(error?.message ?? "Could not load hook formulas");
    });
    return () => { cancelled = true; };
  }, [open, options]);

  // ── Draft with AI
  // One server call to the same engine the agent uses (post-writer skill + the
  // chosen formula's own section + Brand Voice + a fact audit). It never invents
  // facts: where it lacks one it leaves a [[placeholder]] and says so.
  const handleGenerate = async () => {
    if (!topic.trim()) {
      toast.error("Enter a topic first");
      return;
    }
    setGenerating(true);
    const loadingId = toast.loading(selectedFormula ? `Writing a "${selectedFormula.name}" post...` : "Picking a post type and writing...");
    try {
      const { data, error } = await aiApi.draftPost({
        topic: topic.trim(),
        formula_code: formulaCode ?? undefined,
        goal: goal === "auto" ? undefined : goal,
        length,
        tone,
      });
      toast.dismiss(loadingId);
      if (error || !data) {
        if (!isCreditsExhaustedMessage(error?.message)) toast.error(error?.message ?? "Generation failed"); // out of credits: the shared toast already says so
        return;
      }
      editor?.commands.setContent(textToParagraphs(data.content));
      setAiOpen(false);
      toast.success(draftedToast(data.formula));
      // Be straight about what the writer could not know.
      if (data.needs_input.length) toast.warning(`Fill in before posting: ${data.needs_input.join("; ")}`, { duration: 10000 });
      if (data.unverified_numbers.length) toast.warning(`Check these numbers, they are not from your topic: ${data.unverified_numbers.join(", ")}`, { duration: 10000 });
      if (data.short_on_material) toast.info("Kept to the facts you gave, so it is short. Add real details to your topic for a deeper post.", { duration: 8000 });
    } catch (err) {
      toast.dismiss(loadingId);
      if (!isCreditsExhaustedMessage(err instanceof Error ? err.message : null)) toast.error(err instanceof Error ? err.message : "Generation failed");
    } finally {
      setGenerating(false);
    }
  };

  // ── AI action handler (selection + document)
  const handleAIAction = useCallback(async (action: AIAction): Promise<string> => {
    setAiBusy(true);
    try {
      const isSelectionAction = action.id !== "humanize" && action.id !== "refine";
      const sel = isSelectionAction && editor
        ? editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, " ")
        : "";
      const full = editor?.getText() ?? "";
      const { system, prompt } = action.buildPrompt(sel, full);
      const { data, error } = await aiApi.editText({ system, prompt, skills: skillsFor(action), max_tokens: 1500, temperature: 0.7 });
      if (error || !data) {
        if (!isCreditsExhaustedMessage(error?.message)) toast.error(error?.message ?? `${action.label} failed`);
        return "";
      }
      const text = (data.text ?? data.generatedText ?? "").trim();
      if (!text) {
        toast.error("AI returned empty result");
        return "";
      }
      toast.success(`${action.label} applied`);
      return textToParagraphs(text);
    } catch (err) {
      if (!isCreditsExhaustedMessage(err instanceof Error ? err.message : null)) toast.error(err instanceof Error ? err.message : "AI action failed");
      return "";
    } finally {
      setAiBusy(false);
    }
  }, [editor]);

  // ── Schedule
  const handleSubmit = async (status: "scheduled" | "draft") => {
    if (!accountId) {
      toast.error("Pick a LinkedIn account first");
      return;
    }
    const text = editor?.getText().trim() ?? "";
    if (!text) {
      toast.error("Post content is required");
      return;
    }
    if (status === "scheduled" && !date) {
      toast.error("Pick a schedule date");
      return;
    }
    if (postImages.uploading) {
      toast.error("Wait for the images to finish uploading");
      return;
    }
    if (postImages.failed) {
      toast.error("An image did not upload. Remove it or add it again.");
      return;
    }
    const attachmentFileIds = postImages.fileIds;
    setSaving(true);
    try {
      let scheduledAt: string | undefined;
      if (date) {
        const [h, m] = time.split(":").map(Number);
        const d = new Date(date);
        d.setHours(h, m, 0, 0);
        scheduledAt = d.toISOString();
      }
      const { error } = post
        ? await feedApi.updatePost({
            post_id: post.id,
            linkedin_account_id: accountId,
            text,
            scheduled_at: scheduledAt,
            timezone,
            // Always sent so clearing the field removes a previously attached link.
            external_link: externalLink,
            // Always sent too, so removing an image takes it off the post.
            attachment_file_ids: attachmentFileIds,
            status,
          })
        : await feedApi.schedulePost({
            workspace_id: workspaceId,
            linkedin_account_id: accountId,
            text,
            scheduled_at: scheduledAt,
            timezone,
            external_link: externalLink || undefined,
            attachment_file_ids: attachmentFileIds.length ? attachmentFileIds : undefined,
            status,
          });
      if (error) {
        toast.error(`Failed to ${status === "draft" ? "save draft" : "schedule"}: ` + error.message);
        return;
      }
      toast.success(
        status === "draft"
          ? "Draft saved"
          : post?.status === "scheduled"
            ? "Changes saved"
            : "Post scheduled",
      );
      onCreated();
      onOpenChange(false);
    } catch (err) {
      toast.error("Unexpected error");
    } finally {
      setSaving(false);
    }
  };

  const activeAccount = accounts.find((a: any) => a.id === accountId);
  const previewAccount = activeAccount
    ? {
        account_name: (activeAccount as any).name ?? "LinkedIn Account",
        profile_picture_url: (activeAccount as any).profile_picture_url ?? (activeAccount as any).profileUrl ?? undefined,
      }
    : undefined;

  let scheduledTime: string | null = null;
  if (date) {
    const [h, m] = time.split(":").map(Number);
    const d = new Date(date);
    d.setHours(h, m, 0, 0);
    scheduledTime = d.toISOString();
  }

  const editorText = editor?.getText() ?? "";
  const charCount = editorText.length;
  const wordCount = editorText.trim() ? editorText.trim().split(/\s+/).length : 0;
  const isBusy = generating || saving || aiBusy;
  const cannotSave = isBusy || !editorText.trim() || postImages.uploading;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="flex h-[90vh] max-h-[880px] max-w-5xl flex-col gap-0 overflow-y-auto rounded-xl p-0 lg:overflow-hidden">
        <DialogHeader className="shrink-0 border-b px-6 py-4 text-left">
          <DialogTitle className="text-base">{isEdit ? "Edit post" : "Write post"}</DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? "Update the text, timing or account. Saving as a draft unschedules it."
              : "Draft with AI or write it yourself, then schedule it."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid shrink-0 grid-cols-1 lg:min-h-0 lg:flex-1 lg:shrink lg:grid-cols-[minmax(0,1fr)_340px] lg:overflow-hidden">
          {/* ── Write */}
          <div className="flex flex-col gap-4 p-5 lg:min-h-0 lg:overflow-y-auto">
            <section className="shrink-0 rounded-lg border bg-muted/30">
              <button
                type="button"
                onClick={() => setAiOpen((v) => !v)}
                aria-expanded={aiOpen}
                className="flex w-full items-center justify-between rounded-lg px-4 py-3 text-sm font-medium hover:bg-muted/50"
              >
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="size-4 text-primary" /> Draft with AI
                </span>
                <span className="inline-flex items-center gap-2 text-xs font-normal text-muted-foreground">
                  {!aiOpen && selectedFormula && selectedFormula.name}
                  <ChevronDown className={cn("size-4 transition-transform", aiOpen && "rotate-180")} />
                </span>
              </button>

              {aiOpen && (
                <div className="space-y-3 border-t px-4 pb-4 pt-3">
                  <Textarea
                    id="compose-topic"
                    aria-label="Topic or angle"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="What's the post about? e.g. Why our support team cut escalation time by 60%, and the boring process behind it"
                    rows={2}
                    disabled={isBusy}
                    className="resize-none bg-background text-sm"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={tone} onValueChange={setTone} disabled={isBusy}>
                      <SelectTrigger className="h-9 w-[150px] bg-background text-sm" aria-label="Tone">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TONES.map((t) => (
                          <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setMoreOpen((v) => !v)}
                      aria-expanded={moreOpen}
                      aria-controls="compose-more-options"
                      className="h-9 text-muted-foreground"
                    >
                      More options
                      {!moreOpen && (formulaCode || goal !== "auto" || length !== "medium") && (
                        <span className="text-xs text-foreground/70">(changed)</span>
                      )}
                      <ChevronDown className={cn("transition-transform", moreOpen && "rotate-180")} />
                    </Button>
                    <Button
                      type="button"
                      onClick={(e) => {
                        // Belt + suspenders: explicit type="button" above plus
                        // preventDefault in case any enclosing Radix Portal
                        // behaves like a form on click.
                        e.preventDefault();
                        handleGenerate();
                      }}
                      disabled={isBusy || !topic.trim()}
                      className="ml-auto"
                    >
                      {generating ? <Loader2 className="animate-spin" /> : <Sparkles />}
                      {editorText ? "Regenerate" : "Generate draft"}
                    </Button>
                  </div>
                  {moreOpen && (
                    <div id="compose-more-options" className="space-y-2 rounded-lg border bg-background/60 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <HookFormulaPicker formulas={options?.formulas ?? []} loading={!options && !optionsError} value={formulaCode} onChange={setFormulaCode} />
                        <Select value={goal} onValueChange={setGoal} disabled={isBusy}>
                          <SelectTrigger className="h-9 w-[150px] bg-background text-sm" aria-label="Goal">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="auto">Goal: Auto</SelectItem>
                            {(options?.goals ?? []).map((g) => (
                              <SelectItem key={g.value} value={g.value}>{GOAL_LABELS[g.value] ?? g.value}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Select value={length} onValueChange={(v) => setLength(v as "short" | "medium" | "long")} disabled={isBusy}>
                          <SelectTrigger className="h-9 w-[180px] bg-background text-sm" aria-label="Length">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(options?.lengths ?? [{ value: "short", label: "Short", chars: [300, 500] }, { value: "medium", label: "Medium", chars: [900, 1300] }, { value: "long", label: "Long", chars: [1500, 1900] }] as PostOptions["lengths"]).map((l) => (
                              <SelectItem key={l.value} value={l.value}>{l.label} ({l.chars[0]}-{l.chars[1]})</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {selectedFormula && (
                        <p className="text-xs leading-snug text-muted-foreground">
                          <span className="font-medium text-foreground/70">Best for: </span>
                          {selectedFormula.best_for || "General"}
                        </p>
                      )}
                    </div>
                  )}
                  {optionsError && (
                    <p className="text-xs leading-snug text-amber-700 dark:text-amber-400">Could not load the post styles ({optionsError}). Generating still works on Auto.</p>
                  )}
                </div>
              )}
            </section>

            {/* The post: AI edits, the text, its images and the count, in one bordered box. */}
            <section className="flex min-h-[340px] flex-1 flex-col overflow-hidden rounded-lg border border-input bg-background shadow-sm transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/40">
              {/* DocumentAIToolbar uses Tooltip but doesn't mount its own provider. */}
              <TooltipProvider delayDuration={200}>
                <DocumentAIToolbar editor={editor} busy={aiBusy} onAIAction={handleAIAction} />
              </TooltipProvider>

              <div className="relative min-h-[220px] flex-1 cursor-text overflow-y-auto" onClick={() => editor?.commands.focus()}>
                <AIToolbar editor={editor} busy={aiBusy} onAIAction={handleAIAction} />
                {editor && <EditorContent editor={editor} />}
                {!editorText && (
                  <p className="pointer-events-none absolute inset-x-4 top-3.5 text-[15px] text-muted-foreground/70">
                    Write your post here, or generate a draft above. Select any text to rewrite it with AI.
                  </p>
                )}
              </div>

              <PostImagesField
                images={postImages.images}
                onAdd={postImages.add}
                onRemove={postImages.remove}
                disabled={saving}
                className="shrink-0 border-t px-4 py-3"
              />

              <div
                className={cn(
                  "flex shrink-0 items-center justify-end gap-3 border-t bg-muted/30 px-4 py-1.5 font-mono text-[11px]",
                  charCount > 3000 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
                )}
              >
                <span>{charCount.toLocaleString()} / 3,000 chars</span>
                <span>{wordCount} words</span>
              </div>
            </section>
          </div>

          {/* ── Preview */}
          <div className="flex min-h-[380px] flex-col border-t bg-muted/30 p-5 lg:min-h-0 lg:border-l lg:border-t-0">
            <p className="mb-3 shrink-0 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Preview
            </p>
            <PostPreview
              post={{
                text: escapeHtml(editorText),
                external_link: externalLink || null,
                attachments: postImages.images.map((img) => ({ id: img.id ?? undefined, preview: img.preview, name: img.name })),
              }}
              account={previewAccount}
              scheduledTime={scheduledTime}
              timezone={timezone}
              className="min-h-0 flex-1"
            />
          </div>
        </div>

        {/* ── Publish settings + actions */}
        <div className="shrink-0 border-t bg-muted/20">
          <div className="flex flex-wrap items-end gap-3 px-6 py-3.5">
            <div className="flex flex-col gap-1">
              <Label className="text-[11px] text-muted-foreground">Account</Label>
              <Select value={accountId} onValueChange={setAccountId} disabled={isBusy}>
                <SelectTrigger className="h-9 bg-background w-[190px] text-sm">
                  <SelectValue placeholder="Select account..." />
                </SelectTrigger>
                <SelectContent>
                  {accounts
                    .filter((a: any) => a.status === "active" || a.id === accountId)
                    .map((a: any) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name ?? "LinkedIn Account"}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1">
              <Label className="text-[11px] text-muted-foreground">Date</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="h-9 bg-background w-[140px] justify-start text-sm font-normal" disabled={isBusy}>
                    <CalendarIcon className="text-muted-foreground" />
                    {date ? fmtDate(date) : "Pick a date"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <RdpCalendar
                    mode="single"
                    selected={date ?? undefined}
                    onSelect={(d) => d && setDate(d)}
                    disabled={(d) => d < new Date(new Date().setHours(0, 0, 0, 0))}
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="flex flex-col gap-1">
              <Label className="text-[11px] text-muted-foreground">Time</Label>
              <Select value={time} onValueChange={setTime} disabled={isBusy}>
                <SelectTrigger className="h-9 bg-background w-[110px] text-sm"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-60">
                  {timeOptions.map((t) => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1">
              <Label className="text-[11px] text-muted-foreground">Timezone</Label>
              <Select value={timezone} onValueChange={setTimezone} disabled={isBusy}>
                <SelectTrigger className="h-9 bg-background w-[270px] text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {timezoneOptions.map((tz) => (
                    <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex min-w-[180px] flex-1 flex-col gap-1">
              <Label className="text-[11px] text-muted-foreground">Link (optional)</Label>
              <div className="relative">
                <LinkIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="url"
                  placeholder="https://example.com"
                  value={externalLink}
                  onChange={(e) => setExternalLink(e.target.value)}
                  className="h-9 bg-background pl-8 text-sm"
                  disabled={isBusy}
                />
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 border-t bg-background px-6 py-3">
            <Button variant="ghost" onClick={handleClose} disabled={isBusy}>
              Cancel
            </Button>
            <Button
              variant="outline"
              onClick={() => handleSubmit("draft")}
              disabled={cannotSave}
            >
              Save as draft
            </Button>
            <Button onClick={() => handleSubmit("scheduled")} disabled={cannotSave}>
              {saving ? <Loader2 className="animate-spin" /> : <Send />}
              {post?.status === "scheduled" ? "Save changes" : "Schedule post"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Wrap plain text returned by the AI in `<p>` tags for TipTap. */
function textToParagraphs(text: string): string {
  if (!text) return "";
  if (text.includes("<p>") || text.includes("<br")) return text;
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// The writing prompts live on the server (api-server/src/services/ai/post-draft.ts),
// built from the skill files, so Draft with AI and the agent write the same way.
