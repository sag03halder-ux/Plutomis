"use client";

/**
 * Generative UI: maps a tool result's typed `ui` payload to a real component.
 * The model only chooses WHICH tool to call; it never writes markup, so what
 * renders here is always one of these known components with validated data.
 */

import type { ActionState, AgentUi, MemoryScope, QuestionAnswer, QuestionChoice } from "@/lib/api/agent-api";
import type { ProposalStatus } from "@/components/agent/cards/SetupCards";
import { renderUi } from "@/components/copilot/cards/registry";

/** What the workspace-tool cards (action, confirm, memory) need from the chat. */
export interface ActionHandlers {
  state: (actionId: string) => ActionState | undefined;
  onConfirm: (actionId: string, edits?: { goal?: string }) => void;
  onDecline: (actionId: string) => void;
  onUndo: (actionId: string) => void;
  onRemember: (actionId: string, edits?: { title?: string; body?: string; scope?: MemoryScope }) => void;
}

/** Draws one tool result through the renderer registry (components/copilot/cards/registry.tsx). An unknown card type is skipped, never rendered raw. */
export function GenerativeUi({
  ui, busy, onAsk, proposalStatus, onApply, onDismiss, actions, answers, onAnswer, onPrefill,
}: {
  ui: AgentUi;
  busy: boolean;
  onAsk: (text: string) => void;
  proposalStatus: (proposalId: string) => ProposalStatus;
  onApply: (proposalId: string) => void;
  onDismiss: (proposalId: string) => void;
  actions: ActionHandlers;
  answers?: Record<string, QuestionAnswer[]>;
  onAnswer?: (questionId: string, choices: QuestionChoice[]) => void;
  onPrefill?: (text: string) => void;
}) {
  return renderUi(ui, { busy, onAsk, proposalStatus, onApply, onDismiss, actions, answers, onAnswer, onPrefill });
}
