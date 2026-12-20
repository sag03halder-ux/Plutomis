"use client";

/**
 * Cards for what the workspace tools did (migration 59):
 *  - ActionCard: a write that ran, with an Open link and Undo while it can still be taken back;
 *  - ConfirmCard: a step that waits for the person (delete, send, book). Nothing has happened until they press the button;
 *  - MemoryProposalCard: the Remember chip, stored only when the person confirms;
 *  - MemoryUsedChips: which saved memories the answer relied on.
 * The model never sends markup: these render typed data only.
 */

import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight, BookOpen, CheckCircle2, Bot, Brain, CalendarCheck, CheckSquare, FileText, Handshake, Loader2, Megaphone, MessageSquare, Pencil, Table2, Trash2, Undo2, UserRound, type LucideIcon,
} from "lucide-react";
import type { ActionCardData, ActionState, ConfirmCardData, MemoryProposalData, MemoryScope, MemoryUsedData } from "@/lib/api/agent-api";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, clip } from "@/components/agent/cards/shared";
import { cn } from "@/lib/utils";

const TOOL_ICON: Record<string, LucideIcon> = {
  create_task: CheckSquare, update_task: CheckSquare, comment_on_task: CheckSquare, delete_task: Trash2,
  update_person: UserRound, add_crm_note: UserRound, create_deal: Handshake, move_deal: Handshake,
  create_doc: BookOpen, append_to_doc: BookOpen, draft_message: MessageSquare, propose_booking: CalendarCheck, propose_memory: Brain,
  create_lead_sheet: Table2, update_lead_sheet: Table2, create_campaign_draft: Megaphone, update_campaign: Megaphone, create_template: FileText, update_template: FileText,
  propose_bot_config: Bot, propose_booking_setup: CalendarCheck, propose_profile_changes: Brain,
  use_ai_for_follow_up: Megaphone, edit_follow_up_goal: Megaphone, use_fixed_follow_up: Megaphone, edit_follow_up_text: Megaphone, edit_follow_up_timing: Megaphone,
  attach_lead_sheet: Table2, detach_lead_sheet: Table2, edit_campaign_hours: Megaphone, duplicate_campaign: Megaphone,
};

function Details({ rows }: { rows: { label: string; value: string }[] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 px-4 pb-3 text-xs">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="min-w-0 break-words [overflow-wrap:anywhere]">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function OpenLink({ to, label = "Open" }: { to: string | null | undefined; label?: string }) {
  if (!to || !to.startsWith("/")) return null;
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
      {label} <ArrowRight className="size-3" />
    </Link>
  );
}

function Head({ tool, title, done }: { tool: string; title: string; done?: boolean }) {
  const Icon = done ? CheckCircle2 : TOOL_ICON[tool] ?? CheckSquare;
  return (
    <div className="flex items-center gap-2 border-b px-4 py-2.5 text-xs font-medium text-muted-foreground">
      <Icon className={cn("size-3.5 shrink-0", done && "text-emerald-600 dark:text-emerald-400")} />
      <span className="min-w-0 flex-1 truncate">{title}</span>
    </div>
  );
}

// ─── A write that ran ───────────────────────────────────────────────────────

export function ActionCard({ data, state, busy, onUndo }: { data: ActionCardData; state?: ActionState; busy: boolean; onUndo: (actionId: string) => void }) {
  const status = state?.status ?? data.status;
  const undone = status === "undone";
  const undoable = (state?.undoable ?? data.undoable) && status === "done";
  const working = status === "running";
  return (
    <Card className={cn(undone && "opacity-70")}>
      <Head tool={data.tool} title={undone ? `${data.title} (undone)` : data.title} done={status === "done"} />
      <p className={cn("px-4 py-3 text-sm leading-relaxed", undone && "line-through decoration-muted-foreground/50")}>{state?.summary ?? data.summary}</p>
      <Details rows={data.details} />
      <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5">
        <OpenLink to={state?.open_url ?? data.open_url} />
        {undoable ? (
          <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2 text-xs" disabled={busy || working} onClick={() => onUndo(data.action_id)}>
            {working ? <Loader2 className="size-3 animate-spin" /> : <Undo2 className="size-3" />} Undo
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">{undone ? "Undone" : "Saved in the activity history"}</span>
        )}
      </div>
    </Card>
  );
}

// ─── A step that waits for the person ───────────────────────────────────────

export function ConfirmCard({ data, state, busy, onConfirm, onDecline }: { data: ConfirmCardData; state?: ActionState; busy: boolean; onConfirm: (id: string, edits?: { goal?: string }) => void; onDecline: (id: string) => void }) {
  const status = state?.status ?? "pending";
  const pending = status === "pending";
  const running = status === "running";
  // the goal of a follow-up written by AI is edited right here: it is mandatory, so Confirm waits for one
  const [goal, setGoal] = useState(data.editable_goal ?? "");
  const editGoal = pending && data.editable_goal != null;
  const goalMissing = editGoal && goal.trim().length === 0;
  const closed: Record<string, string> = { done: "Done", declined: "Not done. You said no.", expired: "Expired. Ask Pluto again.", failed: "This could not be done.", undone: "Done, then undone" };
  return (
    <Card className={cn(data.destructive && pending && "border-destructive/40")}>
      <Head tool={data.tool} title={pending || running ? data.title : data.title.replace(/[?]$/, "")} />
      <div className="space-y-2 px-4 py-3">
        <p className="text-sm font-medium leading-relaxed">{data.summary}</p>
        {data.draft_text && (
          <blockquote className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border-l-2 bg-muted/50 px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]">{data.draft_text}</blockquote>
        )}
        {data.reason && pending && <p className="text-xs text-muted-foreground">{data.reason}</p>}
      </div>
      <Details rows={editGoal ? data.details.filter((r) => r.label !== "How it is written") : data.details} />
      {editGoal && (
        <div className="grid gap-1.5 px-4 pb-3">
          <Label htmlFor={`goal-${data.action_id}`} className="text-xs font-medium text-muted-foreground">Goal for this follow-up</Label>
          <Input id={`goal-${data.action_id}`} value={goal} maxLength={300} aria-invalid={goalMissing || undefined} aria-describedby={goalMissing ? `goal-err-${data.action_id}` : undefined} onChange={(e) => setGoal(e.target.value)} disabled={busy || running} />
          {goalMissing && <p id={`goal-err-${data.action_id}`} role="alert" className="text-xs text-red-700 dark:text-red-300">Add a goal so the AI knows what this follow-up should do.</p>}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2.5">
        {pending || running ? (
          <>
            <p className="text-xs text-muted-foreground">Nothing happens until you press the button.</p>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={busy || running} onClick={() => onDecline(data.action_id)}>Not now</Button>
              <Button size="sm" variant={data.destructive ? "destructive" : "default"} disabled={busy || running || goalMissing} onClick={() => onConfirm(data.action_id, editGoal && goal.trim() !== data.editable_goal ? { goal: goal.trim() } : undefined)}>
                {running && <Loader2 className="animate-spin" />} {data.confirm_label}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">{closed[status] ?? status}</p>
            {status === "done" && <OpenLink to={state?.open_url ?? data.open_url} />}
          </>
        )}
      </div>
    </Card>
  );
}

// ─── The Remember chip ──────────────────────────────────────────────────────

const SCOPE_LABEL: Record<MemoryScope, string> = { user: "Just for you", workspace: "For the whole team" };

export function MemoryProposalCard({
  data, state, busy, onRemember, onDecline,
}: {
  data: MemoryProposalData;
  state?: ActionState;
  busy: boolean;
  onRemember: (id: string, edits?: { title?: string; body?: string; scope?: MemoryScope }) => void;
  onDecline: (id: string) => void;
}) {
  const status = state?.status ?? "pending";
  const pending = status === "pending";
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(data.title);
  const [body, setBody] = useState(data.body);
  const [scope, setScope] = useState<MemoryScope>(data.scope);
  const edited = title !== data.title || body !== data.body || scope !== data.scope;

  if (!pending) {
    return (
      <div className="inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1.5 text-xs text-muted-foreground">
        <Brain className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          {status === "done" ? <>Remembered: {clip(state?.summary ?? title, 60)}</> : status === "declined" ? "Not saved" : status === "undone" ? "Memory removed" : status === "expired" ? "Expired" : "Could not save"}
        </span>
        {status === "done" && <Link to="/memory" className="shrink-0 font-medium text-primary hover:underline">Memory</Link>}
      </div>
    );
  }

  return (
    <Card>
      <Head tool="propose_memory" title="Remember this?" />
      <div className="space-y-2 px-4 py-3">
        {editing ? (
          <div className="space-y-2">
            <Input aria-label="Memory title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
            <Textarea aria-label="Memory text" value={body} maxLength={2000} rows={3} onChange={(e) => setBody(e.target.value)} />
            {data.can_share && (
              <div role="radiogroup" aria-label="Who is this for" className="flex gap-2">
                {(["user", "workspace"] as MemoryScope[]).map((s) => (
                  <button key={s} type="button" role="radio" aria-checked={scope === s} onClick={() => setScope(s)}
                    className={cn("rounded-full border px-3 py-1 text-xs transition-colors", scope === s ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted")}>
                    {SCOPE_LABEL[s]}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <p className="text-sm font-medium">{title}</p>
            <p className="text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{body}</p>
          </>
        )}
        <p className="text-xs text-muted-foreground">{SCOPE_LABEL[scope]}. {data.note ?? "You can edit or archive it any time in Memory."}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2.5">
        <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2 text-xs" onClick={() => setEditing((v) => !v)}><Pencil className="size-3" /> {editing ? "Done editing" : "Edit"}</Button>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecline(data.action_id)}>Not now</Button>
          <Button size="sm" disabled={busy || !title.trim() || !body.trim()} onClick={() => onRemember(data.action_id, edited ? { title, body, scope } : undefined)}>Remember</Button>
        </div>
      </div>
    </Card>
  );
}

// ─── Memory used in the answer ──────────────────────────────────────────────

export function MemoryUsedChips({ memories }: MemoryUsedData) {
  if (memories.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Memory used in this answer">
      <span className="text-muted-foreground">Using memory</span>
      {memories.map((m) => (
        <Link key={m.id} to={`/memory?open=${encodeURIComponent(m.id)}`} title={`${m.scope === "workspace" ? "Team" : "Personal"} memory. Open it to correct it.`}
          className="inline-flex max-w-[16rem] items-center gap-1 rounded-full border bg-card px-2.5 py-1 transition-colors hover:bg-muted">
          <Brain className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{m.title}</span>
        </Link>
      ))}
    </div>
  );
}
