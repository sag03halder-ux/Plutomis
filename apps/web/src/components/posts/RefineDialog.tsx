"use client";

/**
 * RefineDialog — let the user add extra prompts to the AI and regenerate
 * an existing generated post in place.
 *
 * Flow:
 *  1. User opens a draft or review post and clicks Refine.
 *  2. Modal shows the current content + a textarea for instructions.
 *  3. With an instruction: reviseGeneratedPost() applies it to THIS post ("shorter", "stronger hook") and shows the result.
 *     Without one: generatePostFromTopic() writes a new version from the trend.
 *  4. Apply overwrites the post's content with updateGeneratedPost(); nothing is saved before that.
 *
 * Until 2026-11-20 the instruction was never sent to the AI: a new post was written from the trend and the instruction pasted under it
 * as "--- Refinement notes: ...", which ended up in the post.
 */

import { isCreditsExhaustedMessage } from "@/lib/credits-exhausted";
import { useState } from "react";
import { Sparkles, Loader2, X, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  generatePostFromTopic,
  reviseGeneratedPost,
  updateGeneratedPost,
  type GeneratedPost,
} from "@/lib/api/trends-api";
import { toast } from "sonner";

const PRESETS: { label: string; value: string }[] = [
  { label: "More conversational", value: "Write more conversationally, as if talking to one smart friend." },
  { label: "More specific", value: "Make it more specific using only the facts, numbers and names already in the post. Do not add new ones." },
  { label: "Stronger hook", value: "Open with a number-first line or a contrarian take. Avoid question openers." },
  { label: "Shorter (under 600 chars)", value: "Cut to under 600 characters. Keep only the strongest sentence." },
  { label: "Add a closing question", value: "Close with one genuine question the reader might answer." },
];

interface RefineDialogProps {
  post: GeneratedPost | null;
  workspaceId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onRefined: () => void;
}

export function RefineDialog({ post, workspaceId, open, onOpenChange, onRefined }: RefineDialogProps) {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  if (!post) return null;

  // The backend generate endpoint is keyed by trend_id. If a post doesn't
  // have a trend (rare — only happens for manual drafts), fall back to a
  // inline message asking the user to regenerate from a trend.
  const topicId = post.trend_id ?? null;
  const hasTopic = !!topicId;

  const handlePreset = (value: string) => {
    setPrompt((prev) => (prev ? `${prev}\n${value}` : value));
  };

  const handleRegenerate = async () => {
    const instruction = prompt.trim();
    if (!instruction && !topicId) {
      toast.error("Write what to change, for example: shorter, or a stronger first line.");
      return;
    }
    setLoading(true);
    setPreview(null);
    try {
      // an instruction is applied to this post; with none, a new version is written from the trend
      const next = instruction
        ? await reviseGeneratedPost(post.id, workspaceId, instruction, post.content)
        : (await generatePostFromTopic(topicId!, workspaceId)).content;
      setPreview(next);
      toast.success(instruction ? "Changes ready. Review and apply." : "New version ready. Review and apply.");
    } catch (err: unknown) {
      if (!isCreditsExhaustedMessage(err instanceof Error ? err.message : null)) toast.error(err instanceof Error ? err.message : "Failed to regenerate"); // out of credits: the shared toast already says so
    } finally {
      setLoading(false);
    }
  };

  const handleApply = async () => {
    if (!preview) return;
    setLoading(true);
    try {
      await updateGeneratedPost(post.id, workspaceId, { content: preview });
      toast.success("Post refined");
      onRefined();
      handleClose();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to apply refinement");
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setPrompt("");
    setPreview(null);
    setLoading(false);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) handleClose(); else onOpenChange(true); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary/10 dark:bg-primary/20 flex items-center justify-center">
              <Sparkles className="w-3.5 h-3.5 text-primary" />
            </div>
            <DialogTitle className="text-base font-semibold">Refine with AI</DialogTitle>
          </div>
          <DialogDescription className="text-xs text-muted-foreground mt-1">
            Add extra prompts so the AI regenerates this post closer to what you want.
            The post id and history stay the same; only the content is replaced.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-0 flex-1 min-h-0 overflow-hidden border-y">
          {/* Left: Current content + refinement input */}
          <div className="p-4 overflow-y-auto border-r space-y-4">
            <div>
              <Label className="text-xs font-semibold text-muted-foreground">Current content</Label>
              <div className="mt-1.5 rounded-lg border bg-muted/20 dark:bg-muted/10 p-3 max-h-[200px] overflow-y-auto">
                <p className="text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {post.content}
                </p>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {post.content.length.toLocaleString()} chars
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="refine-prompt" className="text-xs font-semibold text-muted-foreground">
                  Refinement prompt
                </Label>
                <span className="text-[11px] text-muted-foreground">
                  {prompt.length.toLocaleString()} chars
                </span>
              </div>
              <Textarea
                id="refine-prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="e.g. Make it more conversational, add a stat about SaaS churn, close with a question…"
                rows={6}
                className="resize-none text-sm"
                disabled={loading}
              />
              <div className="flex items-center flex-wrap gap-1.5">
                <span className="text-[11px] text-muted-foreground mr-1">Quick:</span>
                {PRESETS.map((p) => (
                  <Badge
                    key={p.label}
                    variant="secondary"
                    role="button"
                    onClick={() => !loading && handlePreset(p.value)}
                    className="cursor-pointer hover:bg-primary/15 transition-colors"
                  >
                    {p.label}
                  </Badge>
                ))}
              </div>
            </div>
          </div>

          {/* Right: AI output preview */}
          <div className="p-4 bg-muted/10 dark:bg-muted/5 overflow-y-auto min-h-0">
            <div className="flex items-center justify-between mb-2">
              <Label className="text-xs font-semibold text-muted-foreground">AI output</Label>
              {preview && (
                <span className="text-[11px] text-muted-foreground">
                  {preview.length.toLocaleString()} chars
                </span>
              )}
            </div>
            {loading && !preview ? (
              <div className="flex flex-col items-center justify-center h-48 gap-2 text-muted-foreground">
                <Loader2 className="size-5 animate-spin" />
                <p className="text-xs">Regenerating…</p>
              </div>
            ) : preview ? (
              <div className="rounded-lg border bg-background p-3 max-h-[60vh] overflow-y-auto">
                <p className="text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {preview}
                </p>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center h-48 text-center text-muted-foreground">
                <Sparkles className="size-6 mb-2 opacity-40" />
                <p className="text-xs">Click <strong>Regenerate</strong> to draft a new version with your refinements.</p>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={handleClose} disabled={loading}>
            <X className="size-3.5 mr-1.5" /> Cancel
          </Button>
          <Button variant="outline" onClick={handleRegenerate} disabled={loading || (!hasTopic && !prompt.trim())}>
            {loading && !preview ? (
              <Loader2 className="size-3.5 mr-1.5 animate-spin" />
            ) : (
              <RotateCw className="size-3.5 mr-1.5" />
            )}
            Regenerate
          </Button>
          <Button onClick={handleApply} disabled={loading || !preview}>
            {loading && preview ? <Loader2 className="size-3.5 mr-1.5 animate-spin" /> : null}
            Apply Refinement
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
