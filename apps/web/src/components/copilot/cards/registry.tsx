"use client";

/**
 * The renderer registry of the chat: which component draws which result. Two levels, both closed lists:
 *   - `UI_RENDERERS`: the card type a tool result carries (`ui.type`): plan, confirm, action, post, trend, memory, proposals, show-me ...
 *   - `BLOCK_RENDERERS`: the kind of a typed UI block built on the server from a tool that has no card of its own (list, record, metrics, funnel ...).
 * A type or kind that is not here (a newer server) is skipped, or for a block of an unknown kind drawn as nothing; raw JSON or HTML is never rendered.
 */

import type { ReactElement } from "react";
import type { ActionState, AgentUi, QuestionAnswer, QuestionChoice, UiBlock } from "@/lib/api/agent-api";
import { ActionCard, ConfirmCard, MemoryProposalCard, MemoryUsedChips } from "@/components/agent/cards/ActionCards";
import { PostDraftCard, PostListCard } from "@/components/agent/cards/PostCards";
import { ProposalCard, SetupSummaryCard, type ProposalStatus } from "@/components/agent/cards/SetupCards";
import { TrendDetailCard, TrendListCard } from "@/components/agent/cards/TrendCards";
import { PlanCard } from "@/components/copilot/PlanCard";
import { OpenScreenCard } from "@/components/copilot/OpenScreenCard";
import { BriefingBlock, ChecklistBlock, FindingsBlock, FunnelBlock, GenericBlock, ListBlock, MetricsBlock, RecordBlock, SegmentsBlock, SlotsBlock, type BlockProps } from "./BlockCards";
import { QuestionBlock, QuietBlock } from "./SetupFlowCards";
import type { ActionHandlers } from "@/components/agent/GenerativeUi";

export interface RenderEnv {
  busy: boolean;
  onAsk: (text: string) => void;
  /** the answers given to question cards, by question id (the question card shows its answered state from this) */
  answers?: Record<string, QuestionAnswer[]>;
  onAnswer?: (questionId: string, choices: QuestionChoice[]) => void;
  /** puts text in the composer without sending it (the plan card's Edit button) */
  onPrefill?: (text: string) => void;
  proposalStatus: (proposalId: string) => ProposalStatus;
  onApply: (proposalId: string) => void;
  onDismiss: (proposalId: string) => void;
  actions: ActionHandlers;
}

type Of<T extends AgentUi["type"]> = Extract<AgentUi, { type: T }>["data"];
type UiRenderers = { [T in AgentUi["type"]]: (data: Of<T>, env: RenderEnv) => ReactElement | null };

export const UI_RENDERERS: UiRenderers = {
  trend_list: (d, e) => <TrendListCard trends={d.trends} onAsk={e.onAsk} disabled={e.busy} />,
  trend_detail: (d, e) => <TrendDetailCard trend={d} onAsk={e.onAsk} disabled={e.busy} />,
  setup_summary: (d) => <SetupSummaryCard setup={d} />,
  post_list: (d) => <PostListCard posts={d.posts} />,
  post_draft: (d) => <PostDraftCard post={d} />,
  proposal: (d, e) => <ProposalCard diff={d.diff} reason={d.reason} status={e.proposalStatus(d.proposal_id)} onApply={() => e.onApply(d.proposal_id)} onDismiss={() => e.onDismiss(d.proposal_id)} />,
  action_card: (d, e) => <ActionCard data={d} state={e.actions.state(d.action_id) as ActionState | undefined} busy={e.busy} onUndo={e.actions.onUndo} />,
  confirm_card: (d, e) => <ConfirmCard data={d} state={e.actions.state(d.action_id)} busy={e.busy} onConfirm={e.actions.onConfirm} onDecline={e.actions.onDecline} />,
  memory_proposal: (d, e) => <MemoryProposalCard data={d} state={e.actions.state(d.action_id)} busy={e.busy} onRemember={e.actions.onRemember} onDecline={e.actions.onDecline} />,
  memory_used: (d) => <MemoryUsedChips memories={d.memories} />,
  plan_card: (d, e) => <PlanCard planId={d.plan_id} initial={d.plan} onEdit={e.onPrefill} />,
  open_screen: (d) => <OpenScreenCard data={d} />,
  block: (d, e) => renderBlock(d, e),
};

type BlockRenderers = { [K in UiBlock["kind"]]: (p: BlockProps<K>) => ReactElement };
export const BLOCK_RENDERERS: BlockRenderers = {
  list: ListBlock, record: RecordBlock, metrics: MetricsBlock, funnel: FunnelBlock, findings: FindingsBlock, checklist: ChecklistBlock, briefing: BriefingBlock, slots: SlotsBlock, segments: SegmentsBlock, generic: GenericBlock,
  quiet: QuietBlock,
  // the question card needs the answer state and the answer handler, which renderBlock passes through the environment
  question: QuestionBlock as BlockRenderers["question"],
};

export function renderBlock(block: UiBlock, env: Pick<RenderEnv, "onAsk" | "busy"> & Partial<Pick<RenderEnv, "answers" | "onAnswer">>): ReactElement | null {
  const Render = (BLOCK_RENDERERS as Record<string, (p: BlockProps<any> & Record<string, unknown>) => ReactElement>)[block.kind];
  if (!Render) return null;
  if (block.kind === "question") return <Render block={block} onAsk={env.onAsk} busy={env.busy} onAnswer={env.onAnswer} answers={env.answers?.[block.id]} />;
  return <Render block={block} onAsk={env.onAsk} busy={env.busy} />;
}

export function renderUi(ui: AgentUi, env: RenderEnv): ReactElement | null {
  const render = (UI_RENDERERS as Record<string, (data: any, env: RenderEnv) => ReactElement | null>)[ui.type];
  return render ? render(ui.data, env) : null;
}
