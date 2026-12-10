"use client";

import { Link } from "react-router-dom";
import { ActionCard, type ActionAdapter } from "@/components/meeting-notes/ActionCard";
import type { ActionKind, NoteAction } from "@/lib/api/meeting-notes-api";
import { useApprovePlaybookAction, useRefreshPlaybookSlots, useSkipPlaybookAction, useUndoPlaybookAction } from "@/hooks/usePlaybooks";
import type { PlaybookAction, StepKind } from "@/lib/api/playbooks-api";

const KIND: Record<StepKind, ActionKind> = { create_task: "task", followup_message_draft: "followup_message", crm_update: "crm_update", next_meeting_proposal: "next_meeting", create_quote_doc: "quotation", sop_suggestion: "sop_update", memory_proposal: "memory" };

/** A playbook's suggested step as the card meeting notes already use: the payloads are the same shapes, so the same preview, edit, flags and undo apply. */
export const toNoteAction = (a: PlaybookAction): NoteAction => ({
  id: a.id, note_id: a.run_id, kind: KIND[a.kind], label: a.label, status: a.status === "expired" ? "skipped" : a.status === "approved" ? "proposed" : a.status, title: a.title, payload: a.payload, evidence: [], flags: a.flags as any,
  confidence: null, edited: a.edited, lead_id: a.lead_id, person_id: a.person_id, deal_id: a.deal_id, decided_by: a.decided_by, decided_at: a.decided_at, executed_at: a.executed_at, executed_ref: a.executed_ref,
  ledger_action_id: a.ledger_action_id, undoable: a.undoable, undone: a.undone, error: a.error, created_at: a.created_at, already_done: a.already_done,
});

export function PlaybookActionCard({ a, canWrite, showSubject = false }: { a: PlaybookAction; canWrite: boolean; showSubject?: boolean }) {
  const approve = useApprovePlaybookAction();
  const skip = useSkipPlaybookAction();
  const undo = useUndoPlaybookAction();
  const refresh = useRefreshPlaybookSlots();
  const who = a.subject.lead_name ?? a.subject.person_name ?? a.subject.deal_title;
  const adapter: ActionAdapter = {
    approve, skip, undo, refresh,
    why: (
      <>
        <span aria-hidden>·</span>
        <span title={a.evidence.source ? `From your SOP: ${a.evidence.source.quote}` : undefined}>
          {a.trigger_label ?? "A playbook"}: <Link className="underline underline-offset-2" to={`/settings?tab=playbooks&view=edit&id=${a.playbook_id}`}>{a.playbook_name}</Link>
        </span>
        {showSubject && who && <><span aria-hidden>·</span><span>For {who}</span></>}
        {a.status === "expired" && <><span aria-hidden>·</span><span>Expired</span></>}
      </>
    ),
  };
  return <ActionCard a={toNoteAction(a)} noteId="" canWrite={canWrite} onEvidence={() => undefined} adapter={adapter} />;
}
