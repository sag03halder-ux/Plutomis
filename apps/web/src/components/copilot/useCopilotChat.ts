"use client";

/**
 * Pluto conversation as a store that lives above the routes (CopilotProvider): the side panel, the full page and a page change all see the same
 * messages, so the conversation stays while the person navigates. Moved out of the old Content Agent page; history, memory chips, proposals and action
 * cards behave exactly as before.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AgentApiError, applyProposal, confirmAction, declineAction, deleteConversation, dismissProposal, getConversation, listConversations, streamChat, undoAction,
  type ActionState, type AgentUi, type ConversationSummary, type MemoryScope, type PageContext, type QuestionAnswer, type QuestionChoice, type StreamEvent,
} from "@/lib/api/agent-api";
import type { ProposalStatus } from "@/components/agent/cards/SetupCards";
import type { ActionHandlers } from "@/components/agent/GenerativeUi";

export type Item =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; text: string; streaming: boolean }
  | { kind: "tool"; id: string; name: string; ui: AgentUi | null; running: boolean; ok: boolean; error?: string }
  | { kind: "error"; id: string; message: string };

/** A reason Pluto cannot answer right now, shown above the composer. */
export type Blocked = { code: "copilot_disabled" | "copilot_budget_exhausted" | "rate_limited" | "ai_credits_exhausted"; message: string } | null;

/** "Campaign: Q4 Founders" lines, the text the person sees as their own message when they answer a question card. */
export const answerText = (answers: QuestionAnswer[]): string => answers.map((a) => `${TOPIC_LABEL[a.topic] ?? a.topic}: ${a.label}`).join("\n");
const TOPIC_LABEL: Record<string, string> = { campaign: "Campaign", lead_sheet: "Lead sheet", sender: "Sender", follow_up_mode: "Follow-ups" };

const uid = () => Math.random().toString(36).slice(2, 10);
const closeStreaming = (items: Item[]): Item[] => items.map((i) => (i.kind === "assistant" && i.streaming ? { ...i, streaming: false } : i));

export function useCopilotChat(workspaceId: string | null, getContext: () => PageContext | null, onTurnEnd?: () => void) {
  const [items, setItems] = useState<Item[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [proposals, setProposals] = useState<Record<string, ProposalStatus>>({});
  const [actionStates, setActionStates] = useState<Record<string, ActionState>>({});
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<Blocked>(null);
  /** the answers given to question cards, by question id (the card shows "answered" from this; it is rebuilt from the stored messages when a chat is reopened) */
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer[]>>({});
  const abortRef = useRef<AbortController | null>(null);

  const refreshList = useCallback(async () => {
    if (!workspaceId) return;
    try { setConversations(await listConversations(workspaceId)); } catch { /* history is a convenience */ }
  }, [workspaceId]);

  // A fresh chat whenever the workspace changes.
  useEffect(() => {
    abortRef.current?.abort();
    setItems([]); setConversationId(null); setProposals({}); setActionStates({}); setAnswers({}); setBusy(false); setBlocked(null);
    void refreshList();
  }, [workspaceId, refreshList]);

  const handleEvent = useCallback((e: StreamEvent) => {
    switch (e.event) {
      case "conversation": setConversationId(e.data.id); break;
      case "text":
        setItems((prev) => {
          const last = prev[prev.length - 1];
          if (last?.kind === "assistant" && last.streaming) return [...prev.slice(0, -1), { ...last, text: last.text + e.data.delta }];
          return [...prev, { kind: "assistant", id: uid(), text: e.data.delta, streaming: true }];
        });
        break;
      case "tool_start": setItems((prev) => [...closeStreaming(prev), { kind: "tool", id: e.data.id, name: e.data.name, ui: null, running: true, ok: true }]); break;
      case "tool_result": setItems((prev) => prev.map((i) => (i.kind === "tool" && i.id === e.data.id ? { ...i, running: false, ui: e.data.ui, ok: e.data.ok, ...(e.data.error ? { error: e.data.error } : {}) } : i))); break;
      case "budget":
        // credits: the workspace used all of its AI credits (not the daily call budget); the chat already shows the message
        setBlocked(e.data.credits ? { code: "ai_credits_exhausted", message: "Your workspace has used all of its AI credits." } : { code: "copilot_budget_exhausted", message: "The daily model call budget of this workspace is used up. It resets at 00:00 UTC." });
        break;
      case "error": setItems((prev) => [...closeStreaming(prev), { kind: "error", id: uid(), message: e.data.message }]); break;
      case "done": setItems(closeStreaming); break;
    }
  }, []);

  const send = useCallback(async (raw: string, answer?: { questionId: string; choices: QuestionChoice[]; answers: QuestionAnswer[] }) => {
    const message = raw.trim();
    if (!message || busy || !workspaceId) return;
    setInput("");
    setBusy(true);
    setBlocked(null);
    setItems((prev) => [...prev, { kind: "user", id: uid(), text: message }]);
    // an answer to a question card: the card shows its answered state at once, the server checks every id and writes the real message
    if (answer) setAnswers((a) => ({ ...a, [answer.questionId]: answer.answers }));
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await streamChat(workspaceId, { conversationId, message, pageContext: getContext(), ...(answer ? { choices: answer.choices, questionId: answer.questionId } : {}) }, handleEvent, ac.signal);
    } catch (err) {
      if (!ac.signal.aborted) {
        const e = err as AgentApiError;
        if (e.code === "copilot_disabled" || e.code === "copilot_budget_exhausted" || e.code === "rate_limited") {
          setBlocked({ code: e.code, message: e.message });
          if (answer) setAnswers((a) => { const { [answer.questionId]: _gone, ...rest } = a; return rest; });
          setItems((prev) => prev.filter((i) => !(i.kind === "user" && i.text === message && prev[prev.length - 1] === i)));
        } else {
          setItems((prev) => [...closeStreaming(prev), { kind: "error", id: uid(), message: e.code === "network" ? "I could not reach the server. Check your connection and try again." : e.message }]);
        }
      }
    } finally {
      setBusy(false);
      setItems(closeStreaming);
      abortRef.current = null;
      void refreshList();
      onTurnEnd?.();
    }
  }, [busy, workspaceId, conversationId, getContext, handleEvent, refreshList, onTurnEnd]);

  const stop = () => abortRef.current?.abort();

  const newChat = useCallback(() => {
    abortRef.current?.abort();
    setItems([]); setConversationId(null); setProposals({}); setActionStates({}); setAnswers({}); setBusy(false); setBlocked(null);
  }, []);

  const openConversation = useCallback(async (id: string) => {
    if (!workspaceId) return;
    abortRef.current?.abort();
    try {
      const c = await getConversation(workspaceId, id);
      const next: Item[] = [];
      const given: Record<string, QuestionAnswer[]> = {};
      for (const m of c.messages) {
        // an answer to a question card is stored with the message: show it as the short summary the person saw, and mark its card answered
        const choice = m.role === "user" ? m.parts.find((p) => p.type === "choice" && p.answers?.length) : undefined;
        if (choice?.answers) {
          if (choice.question_id) given[choice.question_id] = choice.answers;
          next.push({ kind: "user", id: uid(), text: answerText(choice.answers) });
          continue;
        }
        for (const p of m.parts) {
          if (p.type === "text" && p.text) next.push(m.role === "user" ? { kind: "user", id: uid(), text: p.text } : { kind: "assistant", id: uid(), text: p.text, streaming: false });
          if (p.type === "tool" && p.ui) next.push({ kind: "tool", id: uid(), name: p.name ?? "", ui: p.ui, running: false, ok: true });
        }
      }
      setItems(next);
      setAnswers(given);
      setConversationId(c.id);
      setProposals(Object.fromEntries(Object.entries(c.proposals).map(([k, v]) => [k, v as ProposalStatus])));
      setActionStates(c.actions ?? {});
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open that chat");
    }
  }, [workspaceId]);

  const removeConversation = useCallback(async (id: string) => {
    if (!workspaceId) return;
    try {
      await deleteConversation(workspaceId, id);
      if (id === conversationId) newChat();
      void refreshList();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete that chat");
    }
  }, [workspaceId, conversationId, newChat, refreshList]);

  const onApply = async (proposalId: string) => {
    if (!workspaceId) return;
    setProposals((p) => ({ ...p, [proposalId]: "applying" }));
    try {
      const res = await applyProposal(workspaceId, proposalId);
      setProposals((p) => ({ ...p, [proposalId]: "applied" }));
      const lines = [
        res.report.monitor && `Trend monitor "${res.report.monitor.name}" now follows your keywords.`,
        res.report.feed.updated > 0 && `Engagement updated on ${res.report.feed.updated} account${res.report.feed.updated === 1 ? "" : "s"}.`,
        res.report.feed.created > 0 && "Engagement set up on your LinkedIn account.",
      ].filter(Boolean) as string[];
      toast.success("Applied", { description: lines.join(" ") || undefined });
      res.report.warnings.forEach((w) => toast.warning(w === "no_active_linkedin_account" ? "Engagement is on, but no active LinkedIn account was found to run it." : w));
    } catch (err) {
      const e = err as AgentApiError;
      if (e.code === "stale") { setProposals((p) => ({ ...p, [proposalId]: "stale" })); toast.warning(e.message); }
      else if (e.code === "not_pending") { setProposals((p) => ({ ...p, [proposalId]: "handled" })); toast.info(e.message); }
      else { setProposals((p) => ({ ...p, [proposalId]: "pending" })); toast.error(e.message || "Could not apply that change"); }
    }
  };

  const onDismiss = async (proposalId: string) => {
    if (!workspaceId) return;
    try {
      await dismissProposal(workspaceId, proposalId);
      setProposals((p) => ({ ...p, [proposalId]: "dismissed" }));
    } catch (err) {
      const e = err as AgentApiError;
      if (e.code === "not_pending") setProposals((p) => ({ ...p, [proposalId]: "handled" }));
      else toast.error(e.message || "Could not dismiss that change");
    }
  };

  const setAction = (id: string, patch: Partial<ActionState>) => setActionStates((a) => ({ ...a, [id]: { ...{ status: "pending", undoable: false }, ...a[id], ...patch } }));

  const runCardAction = async (id: string, working: Partial<ActionState>, call: () => ReturnType<typeof confirmAction>, ok: (r: Awaited<ReturnType<typeof confirmAction>>) => void, back: Partial<ActionState>) => {
    setAction(id, working);
    try {
      ok(await call());
    } catch (err) {
      const e = err as AgentApiError;
      if (e.code === "expired") setAction(id, { status: "expired" });
      else if (e.code === "not_pending") { setAction(id, { status: "done" }); toast.info(e.message); }
      else setAction(id, back);
      if (e.code !== "not_pending") toast.error(e.message || "That did not work");
    }
  };

  const actions: ActionHandlers = {
    state: (id) => actionStates[id],
    onConfirm: (id, edits) => {
      if (!workspaceId) return;
      void runCardAction(id, { status: "running" }, () => confirmAction(workspaceId, id, edits), (r) => {
        setAction(id, { status: "done", undoable: !!r.undoable, summary: r.summary, open_url: r.open_url ?? null });
        toast.success("Done", { description: r.summary });
        onTurnEnd?.();
      }, { status: "pending" });
    },
    onRemember: (id, edits?: { title?: string; body?: string; scope?: MemoryScope }) => {
      if (!workspaceId) return;
      void runCardAction(id, { status: "running" }, () => confirmAction(workspaceId, id, edits), (r) => {
        setAction(id, { status: "done", undoable: true, summary: r.summary });
        toast.success("Remembered", { description: r.summary });
        onTurnEnd?.();
      }, { status: "pending" });
    },
    onDecline: (id) => {
      if (!workspaceId) return;
      void declineAction(workspaceId, id).then(() => { setAction(id, { status: "declined" }); onTurnEnd?.(); }).catch((err: AgentApiError) => {
        if (err.code === "not_pending") setAction(id, { status: "done" });
        else toast.error(err.message || "Could not do that");
      });
    },
    onUndo: (id) => {
      if (!workspaceId) return;
      const was = actionStates[id];
      setAction(id, { status: "running" });
      undoAction(workspaceId, id)
        .then((r) => { setAction(id, { status: "undone", undoable: false }); toast.success("Undone", { description: r.summary }); })
        .catch((err: AgentApiError) => { setAction(id, { status: was?.status ?? "done", undoable: was?.undoable ?? true }); toast.error(err.message || "Could not undo that"); });
    },
  };

  /** The person answered a question card: send the chosen option ids (the server checks them against the workspace and writes the message). */
  const answerQuestion = useCallback((questionId: string, choices: QuestionChoice[]) => {
    const block = items.find((i) => i.kind === "tool" && i.ui?.type === "block" && i.ui.data.kind === "question" && i.ui.data.id === questionId);
    const q = block && block.kind === "tool" && block.ui?.type === "block" && block.ui.data.kind === "question" ? block.ui.data : null;
    const answers: QuestionAnswer[] = choices.map((c) => {
      const question = q?.questions.find((x) => x.topic === c.topic);
      const option = question?.options.find((o) => o.id === c.id);
      return { topic: c.topic, id: c.id, label: c.other ? c.other : option?.label ?? c.id };
    });
    void send(answerText(answers), { questionId, choices, answers });
  }, [items, send]);

  return { items, conversationId, conversations, answers, answerQuestion, proposals, actionStates, input, setInput, busy, blocked, send, stop, newChat, openConversation, removeConversation, onApply, onDismiss, actions, refreshList };
}

export type CopilotChat = ReturnType<typeof useCopilotChat>;
