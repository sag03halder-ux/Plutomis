"use client";

/**
 * AI helpers of the email reply box: "Suggest" (three short drafts as chips) and "Write with AI" (one longer draft, with an optional instruction).
 * Same guardrail as the LinkedIn message box: they only put text in the editor. Nothing here sends; the person edits the text and presses Send.
 */
import { useEffect, useRef, useState } from "react";
import { Loader2Icon, PenLineIcon, SparklesIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { emailInboxApi, type EmailAiSuggestion } from "@/lib/api/email-inbox-api";
import { apiMessage } from "@/hooks/useEmailInbox";
import { cn } from "@/lib/utils";

export const INSTRUCTION_MAX = 300;
export const INSTRUCTION_EXAMPLES = ["Decline politely", "Propose Tuesday", "Ask for their deck"];

export type EmailAi = {
  suggestions: EmailAiSuggestion[] | null;
  busy: "suggest" | "reply" | null;
  error: string | null;
  /** the instruction of the last "Write with AI", kept so the draft can be regenerated */
  instruction: string;
  written: boolean;
  suggest: () => Promise<void>;
  write: (instruction: string) => Promise<string | null>;
  hideSuggestions: () => void;
  clearError: () => void;
};

/** State and calls of the AI helpers for one thread. `onText` receives a draft the person asked for (a picked chip is handled by the caller). */
export function useEmailAi(threadId: string | undefined): EmailAi {
  const [suggestions, setSuggestions] = useState<EmailAiSuggestion[] | null>(null);
  const [busy, setBusy] = useState<"suggest" | "reply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [written, setWritten] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const suggest = async () => {
    if (!threadId || busy) return;
    setBusy("suggest");
    setError(null);
    try {
      const r = await emailInboxApi.aiSuggestions(threadId);
      if (alive.current) setSuggestions(r.suggestions);
    } catch (err) {
      if (alive.current) setError(apiMessage(err));
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const write = async (text: string): Promise<string | null> => {
    if (!threadId || busy) return null;
    setBusy("reply");
    setError(null);
    try {
      const r = await emailInboxApi.aiReply(threadId, text);
      if (!alive.current) return null;
      setInstruction(text);
      setWritten(true);
      setSuggestions(null);
      return r.draft.text;
    } catch (err) {
      if (alive.current) setError(apiMessage(err));
      return null;
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  return { suggestions, busy, error, instruction, written, suggest, write, hideSuggestions: () => setSuggestions(null), clearError: () => setError(null) };
}

/** The chips and the error line, above the editor. */
export function EmailAiPanel({ ai, onPick }: { ai: EmailAi; onPick: (text: string) => void }) {
  return (
    <>
      {ai.error && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-sm text-destructive">
          <span className="min-w-0 flex-1 break-words">{ai.error}</span>
          <button type="button" onClick={ai.clearError} className="rounded p-0.5 hover:bg-destructive/10" aria-label="Dismiss the message"><XIcon className="size-3.5" /></button>
        </div>
      )}
      {ai.suggestions && ai.suggestions.length > 0 && (
        <div className="space-y-1.5" aria-label="Suggested replies" data-testid="email-ai-suggestions">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <SparklesIcon className="size-3 text-primary" />AI drafts, not sent. Pick one to edit.
            <button type="button" onClick={ai.hideSuggestions} className="ml-auto rounded p-0.5 hover:bg-accent" aria-label="Hide suggestions"><XIcon className="size-3" /></button>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-3">
            {ai.suggestions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => { onPick(s.text); ai.hideSuggestions(); }}
                className="rounded-lg border bg-background p-2 text-left text-xs leading-snug transition-colors hover:border-primary/40 hover:bg-primary/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="mb-0.5 block text-[10.5px] font-semibold uppercase tracking-wide text-primary">{s.label}</span>
                <span className="line-clamp-4 whitespace-pre-line text-foreground/90">{s.text}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/** The two buttons, under the editor. */
export function EmailAiButtons({ ai, disabled, onDraft }: { ai: EmailAi; disabled?: boolean; onDraft: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(ai.instruction);
  const generate = async () => {
    const draft = await ai.write(text);
    if (draft !== null) {
      onDraft(draft);
      setOpen(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground" onClick={() => void ai.suggest()} disabled={disabled || !!ai.busy}>
        {ai.busy === "suggest" ? <Loader2Icon className="size-4 animate-spin" /> : <SparklesIcon className="size-4" />}Suggest
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground" disabled={disabled || ai.busy === "suggest"}>
            {ai.busy === "reply" ? <Loader2Icon className="size-4 animate-spin" /> : <PenLineIcon className="size-4" />}
            {ai.written ? "Rewrite with AI" : "Write with AI"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] space-y-2.5 p-3">
          <div className="text-sm font-medium">Write the reply with AI</div>
          <p className="text-xs text-muted-foreground">It reads this thread and your Business Profile. You can say what the reply should do. The text goes in the box and nothing is sent.</p>
          <label className="block space-y-1">
            <span className="text-xs font-medium">What should it do? (optional)</span>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, INSTRUCTION_MAX))}
              rows={2}
              maxLength={INSTRUCTION_MAX}
              placeholder="For example: decline politely"
              className="min-h-[3.25rem] resize-none text-sm"
              aria-label="Instruction for the AI"
            />
          </label>
          <div className="flex flex-wrap gap-1.5" aria-label="Examples">
            {INSTRUCTION_EXAMPLES.map((e) => (
              <button key={e} type="button" onClick={() => setText(e)} className={cn("rounded-full border px-2.5 py-1 text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", text === e && "border-primary/40 bg-primary/5 text-primary")}>
                {e}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] text-muted-foreground">{text.length}/{INSTRUCTION_MAX}</span>
            <Button type="button" size="sm" onClick={() => void generate()} disabled={!!ai.busy}>
              {ai.busy === "reply" && <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />}
              {ai.written ? "Write it again" : "Write reply"}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
