"use client";

/**
 * How the tool steps of a conversation are drawn (shared by the side panel and the full page):
 *  - a step that is running: one small chip ("Checking your setup...");
 *  - a read that carries no decision (a "quiet" block): one muted line, and consecutive ones are grouped into one;
 *  - a card (question, plan, confirm, result, list ...): through the renderer registry;
 *  - a step that failed: one muted line with the reason, never an empty gap.
 */

import { Loader2, TriangleAlert } from "lucide-react";
import { GenerativeUi } from "@/components/agent/GenerativeUi";
import type { ActionHandlers } from "@/components/agent/GenerativeUi";
import type { ProposalStatus } from "@/components/agent/cards/SetupCards";
import type { QuestionAnswer, QuestionChoice } from "@/lib/api/agent-api";
import type { QuietLine } from "./cards/SetupFlowCards";
import { TOOL_LABEL } from "./tool-labels";
import type { Item } from "./useCopilotChat";

export type ToolItemT = Extract<Item, { kind: "tool" }>;
export type GroupedItem = Item | { kind: "quiet_group"; id: string; lines: QuietLine[] };

const quietOf = (i: Item): QuietLine | null => {
  if (i.kind !== "tool" || i.running || !i.ui || i.ui.type !== "block" || i.ui.data.kind !== "quiet") return null;
  return { text: i.ui.data.text, tone: i.ui.data.tone };
};

/** Merges runs of quiet tool results into one group; every other item stays as it is. */
export function groupItems(items: Item[]): GroupedItem[] {
  const out: GroupedItem[] = [];
  for (const item of items) {
    const q = quietOf(item);
    const last = out[out.length - 1];
    if (q) {
      if (last && last.kind === "quiet_group") last.lines.push(q);
      else out.push({ kind: "quiet_group", id: item.id, lines: [q] });
    } else out.push(item);
  }
  return out;
}

export interface ToolEnv {
  busy: boolean;
  onAsk: (text: string) => void;
  proposals: Record<string, ProposalStatus>;
  onApply: (id: string) => void;
  onDismiss: (id: string) => void;
  actions: ActionHandlers;
  answers: Record<string, QuestionAnswer[]>;
  onAnswer: (questionId: string, choices: QuestionChoice[]) => void;
  onPrefill: (text: string) => void;
}

export function ToolItem({ item, env }: { item: ToolItemT; env: ToolEnv }) {
  if (item.running) {
    return <span className="inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1.5 text-xs text-muted-foreground"><Loader2 aria-hidden className="size-3 animate-spin" />{TOOL_LABEL[item.name] ?? "Working"}...</span>;
  }
  if (item.ui) {
    return (
      <GenerativeUi ui={item.ui} busy={env.busy} onAsk={env.onAsk} proposalStatus={(id) => env.proposals[id] ?? "pending"} onApply={env.onApply} onDismiss={env.onDismiss} actions={env.actions}
        answers={env.answers} onAnswer={env.onAnswer} onPrefill={env.onPrefill} />
    );
  }
  if (!item.ok) {
    return (
      <p role="status" className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <TriangleAlert aria-hidden className="mt-0.5 size-3 shrink-0" />
        <span className="[overflow-wrap:anywhere]">{item.error ? `That step did not work: ${item.error}` : "That step did not work."}</span>
      </p>
    );
  }
  return null;
}
