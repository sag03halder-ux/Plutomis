/**
 * AIToolbar — AI editing actions for the ComposeDialog.
 *
 * Two surfaces:
 *   1. Document-level (fixed top toolbar) — rewrites the whole post.
 *      Buttons: Humanize, Refine, Change formula.
 *   2. Selection-level (TipTap BubbleMenu) — rewrites the selected text.
 *      Buttons: Rewrite, Shorten, Expand, Add stat, Make conversational,
 *      Add question.
 *
 * Both surfaces call /api/v1/ai/generate (via aiApi.editText) with the system
 * prompt below; the server adds the writing rules it reads from the
 * post-generation skill files (see `skillsFor`). See
 * .agents/skills/post-generation/SKILL.md.
 */

import { useState } from "react";
import { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  Loader2,
  Wand2,
  Sparkles,
  Scissors,
  Maximize2,
  Hash,
  MessageCircle,
  Heart,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Short base voice rules, embedded in every action's system prompt. The server
 * appends the fuller rules from the skill files (api-server/src/services/ai/
 * skill-rules.ts), so do not copy skill text here.
 */
const VOICE_RULES = `Voice rules (apply to every rewrite):
- Write like a real person talking to one smart friend over coffee. Plain language.
- No em-dashes (—) or en-dashes (–). Use commas or rewrite the sentence.
- Never open with a question. Move questions to the close.
- One contrast and one triple per post. Density limit.
- Edit what is there. Do not make it longer unless asked to expand, and never invent facts or numbers.
- Output only the post body. No preamble, no "Here's your post:", no surrounding quotes.`;

interface AIAction {
  id: string;
  label: string;
  icon: React.ElementType;
  /** Build the system + prompt to send to the AI. */
  buildPrompt: (selectedText: string, fullText: string) => { system: string; prompt: string };
}

const SELECTION_ACTIONS: AIAction[] = [
  {
    id: "rewrite",
    label: "Rewrite",
    icon: Wand2,
    buildPrompt: (sel) => ({
      system: `${VOICE_RULES}\n\nYou are rewriting a selected passage of a LinkedIn post. Preserve the surrounding context (style, tone, point of view). Return ONLY the rewritten passage — no preamble, no quotes.`,
      prompt: `Rewrite this passage in the same voice but tighter, fresher, and more specific:\n\n"""${sel}"""`,
    }),
  },
  {
    id: "shorten",
    label: "Shorten",
    icon: Scissors,
    buildPrompt: (sel) => ({
      system: `${VOICE_RULES}\n\nYou are shortening a selected passage. Cut roughly half the words. Keep the strongest sentence. Return ONLY the shortened passage.`,
      prompt: `Shorten this passage by ~50% without losing the core idea:\n\n"""${sel}"""`,
    }),
  },
  {
    id: "expand",
    label: "Expand",
    icon: Maximize2,
    buildPrompt: (sel) => ({
      system: `${VOICE_RULES}\n\nYou are expanding a selected passage. Add a concrete example, a specific number, or a sharper detail. Return ONLY the expanded passage.`,
      prompt: `Expand this passage with a concrete example or detail:\n\n"""${sel}"""`,
    }),
  },
  {
    id: "add-stat",
    label: "Add a stat",
    icon: Hash,
    buildPrompt: (sel) => ({
      system: `${VOICE_RULES}\n\nYou are inserting a single concrete, dated statistic into a passage. If you don't know a real number, name the gap rather than inventing one. Return ONLY the rewritten passage with the stat woven in.`,
      prompt: `Add one specific, dated number to this passage (or note the gap if no real number exists):\n\n"""${sel}"""`,
    }),
  },
  {
    id: "conversational",
    label: "More conversational",
    icon: MessageCircle,
    buildPrompt: (sel) => ({
      system: `${VOICE_RULES}\n\nYou are making a passage sound more conversational — as if talking to one smart friend. Cut formal phrasing. Return ONLY the rewritten passage.`,
      prompt: `Make this passage more conversational:\n\n"""${sel}"""`,
    }),
  },
  {
    id: "add-question",
    label: "Add a question",
    icon: HelpCircle,
    buildPrompt: (sel) => ({
      system: `${VOICE_RULES}\n\nYou are appending a single genuine question to the close of a passage. Not the opening line. Return ONLY the passage with the question appended.`,
      prompt: `Append one genuine closing question to this passage:\n\n"""${sel}"""`,
    }),
  },
];

const DOCUMENT_ACTIONS: AIAction[] = [
  {
    id: "humanize",
    label: "Humanize",
    icon: Heart,
    buildPrompt: (_sel, full) => ({
      system: `${VOICE_RULES}\n\nYou are removing AI tells from a LinkedIn post. Common 2026 tells to strip: 'Here's the thing', 'Let's dive in', 'dive deeper', em-dashes, "what nobody tells you", generic permission frames, "the result?", "plot twist:", emoji-as-decoration. Tighten phrasing. Keep the post's point and structure. Return ONLY the rewritten post.`,
      prompt: `Strip AI tells from this LinkedIn post:\n\n"""${full}"""`,
    }),
  },
  {
    id: "refine",
    label: "Refine (rewrite)",
    icon: Sparkles,
    buildPrompt: (_sel, full) => ({
      system: `${VOICE_RULES}\n\nYou are rewriting a LinkedIn post for clarity, voice, and reach. Tighten the opening, sharpen the close, keep the structure. Return ONLY the rewritten post.`,
      prompt: `Rewrite this post for clarity and voice:\n\n"""${full}"""`,
    }),
  },
];

function HelpCircle(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </svg>
  );
}

interface AIToolbarProps {
  editor: Editor | null;
  /** Whether any AI call is in flight. Disables all buttons globally. */
  busy?: boolean;
  /** Returns the AI's replacement for the given scope. */
  onAIAction: (action: AIAction) => Promise<string>;
}

export function AIToolbar({ editor, busy, onAIAction }: AIToolbarProps) {
  if (!editor) return null;

  return (
    <TooltipProvider delayDuration={200}>
      <BubbleMenu
        editor={editor}
        className="flex items-center gap-1 rounded-lg border bg-background shadow-lg p-1"
      >
        {SELECTION_ACTIONS.map((action) => (
          <ActionButton key={action.id} action={action} editor={editor} busy={busy} onAIAction={onAIAction} />
        ))}
      </BubbleMenu>
    </TooltipProvider>
  );
}

interface ActionButtonProps {
  action: AIAction;
  editor: Editor;
  busy?: boolean;
  onAIAction: (action: AIAction) => Promise<string>;
}

function ActionButton({ action, editor, busy, onAIAction }: ActionButtonProps) {
  const [pending, setPending] = useState(false);
  const Icon = action.icon;

  const handle = async () => {
    if (busy || pending) return;
    const isSelectionAction = SELECTION_ACTIONS.includes(action);
    if (isSelectionAction) {
      const { from, to } = editor.state.selection;
      if (from === to) return; // No selection — bubble won't show, but guard anyway
    }

    setPending(true);
    try {
      const result = await onAIAction(action);
      if (!result) return;
      if (isSelectionAction) {
        const { from, to } = editor.state.selection;
        editor.chain().focus().insertContentAt({ from, to }, result).run();
      } else {
        editor.commands.setContent(result);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          onClick={handle}
          disabled={busy || pending}
          className="h-7 px-2 text-xs gap-1.5"
        >
          {pending ? <Loader2 className="size-3 animate-spin" /> : <Icon className="size-3" />}
          <span>{action.label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <p className="text-xs">{action.label}</p>
      </TooltipContent>
    </Tooltip>
  );
}

interface DocLevelToolbarProps {
  editor: Editor | null;
  busy?: boolean;
  onAIAction: (action: AIAction) => Promise<string>;
}

/**
 * Fixed toolbar above the editor for document-level actions.
 */
export function DocumentAIToolbar({ editor, busy, onAIAction }: DocLevelToolbarProps) {
  if (!editor) return null;
  return (
    <div className={cn(
      "flex items-center gap-1 border-b bg-muted/40 px-2 py-1",
      busy && "opacity-70"
    )}>
      <span className="px-1.5 text-xs text-muted-foreground">
        Edit with AI
      </span>
      {DOCUMENT_ACTIONS.map((action) => (
        <ActionButton
          key={action.id}
          action={action}
          editor={editor}
          busy={busy}
          onAIAction={onAIAction}
        />
      ))}
    </div>
  );
}

/** Humanize gets the scrub checklist; every other edit gets the voice rules. Both forbid inventing facts. */
export const skillsFor = (action: AIAction): "edit" | "humanize" => (action.id === "humanize" ? "humanize" : "edit");

export { SELECTION_ACTIONS, DOCUMENT_ACTIONS, VOICE_RULES };
export type { AIAction };
