"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  BookOpenIcon, BriefcaseIcon, CalendarPlusIcon, CheckIcon, CopyIcon, LightbulbIcon, Loader2Icon, MailIcon, MessageSquareIcon, PencilIcon, ReceiptTextIcon, RefreshCwIcon, SquareCheckBigIcon, TriangleAlertIcon, Undo2Icon, BrainIcon,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge, Tag } from "@/components/ds";
import { useViewerTimeZone } from "@/hooks/useBooking";
import { useApproveAction, useRefreshSlots, useSkipAction, useUndoAction } from "@/hooks/useMeetingNotes";
import { formatInstant } from "@/lib/calendar-time";
import { meetingNotesApi, type ActionKind, type NoteAction } from "@/lib/api/meeting-notes-api";
import { cn } from "@/lib/utils";
import { clock, EvidenceChips } from "./Transcript";

export const KIND_ICON: Record<ActionKind, typeof MailIcon> = {
  task: SquareCheckBigIcon,
  followup_message: MailIcon,
  quotation: ReceiptTextIcon,
  next_meeting: CalendarPlusIcon,
  crm_update: BriefcaseIcon,
  sop_update: BookOpenIcon,
  knowledge_item: LightbulbIcon,
  memory: BrainIcon,
};

/**
 * Playbooks use the same card for their suggested next steps (the payloads are the same): they pass an adapter that sends the four decisions to the
 * playbooks routes instead of a note's, and a line that says why the step was proposed.
 */
type Mut<V> = { mutate: (v: V, o?: any) => void; isPending: boolean };
export interface ActionAdapter {
  approve: Mut<{ id: string; body?: any }>;
  skip: Mut<string>;
  undo: Mut<string>;
  refresh: Mut<string>;
  /** Replaces "From the call" and its timestamps. */
  why?: ReactNode;
}

/** The verb on the button that approves: what will actually happen. */
const APPROVE_LABEL: Record<ActionKind, string> = {
  task: "Create task",
  followup_message: "Save as draft",
  quotation: "Create quote",
  next_meeting: "Create booking link",
  crm_update: "Update CRM",
  sop_update: "Add as suggestion",
  knowledge_item: "Add as draft",
  memory: "Save memory",
};

const PRIORITY = [["", "No priority"], ["2", "High"], ["3", "Medium"], ["4", "Low"]] as const;
const dateOnly = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "");
const longDate = (ymd: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${ymd}T00:00:00Z`));

const Block = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn("rounded-md border bg-muted/30 px-3 py-2 text-sm leading-6", className)}>{children}</div>;
const Field = ({ id, label, children }: { id: string; label: string; children: ReactNode }) => (
  <div className="space-y-1">
    <Label htmlFor={id} className="text-xs">{label}</Label>
    {children}
  </div>
);

/** What an executed action points at. */
function resultLink(a: NoteAction): { to: string; label: string } | null {
  const r = a.executed_ref;
  const res = a.payload.result ?? {};
  if (!r) return null;
  switch (r.type) {
    case "task": return { to: `/tasks?task=${r.id}`, label: "Open the task" };
    case "email_draft": return { to: "/inbox", label: "Open your inbox" };
    case "bot_draft": return { to: "/bot/review", label: "Open the review queue" };
    case "doc": return { to: `/docs/${r.id}`, label: "Open the document" };
    case "doc_suggestion": return res.doc_id ? { to: `/docs/${res.doc_id}`, label: "Review the suggestion" } : null;
    case "booking": return { to: `/calendar?booking=${r.id}`, label: "Open in the calendar" };
    case "knowledge_item": return { to: "/bot", label: "Review in the Bot" };
    case "memory": return { to: `/memory?open=${r.id}`, label: "Open the memory" };
    case "deal": return { to: "/crm/deals", label: "Open the deal" };
    case "person": return { to: `/crm/people/${r.id}`, label: "Open the person" };
    default: return null;
  }
}

function Flags({ a, checked, onChecked }: { a: NoteAction; checked: boolean; onChecked: (v: boolean) => void }) {
  const flags = a.flags;
  if (flags.length === 0) return null;
  const needs = flags.some((f) => f.severity === "check" && f.code !== "choose_doc");
  return (
    <div className="space-y-2" data-testid="flags">
      {flags.map((f) => (
        <div key={f.code} className={cn("rounded-md border px-3 py-2 text-sm", f.severity === "check" ? "border-warning/50 bg-warning-bg/60 text-warning-fg" : "bg-muted/30 text-muted-foreground")}>
          <p className="flex items-start gap-2"><TriangleAlertIcon aria-hidden className={cn("mt-1 size-3.5 shrink-0", f.severity === "info" && "hidden")} /> <span>{f.message}</span></p>
          {(f.items?.length ?? 0) > 0 && (
            <p className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-5">
              {f.items!.map((i) => <Tag key={i} className="border-warning/40 bg-background text-foreground">{i}</Tag>)}
            </p>
          )}
          {(f.at?.length ?? 0) > 0 && <p className="mt-1.5 pl-5 text-xs">Said at {f.at!.slice(0, 4).map((m) => clock(m)).join(", ")}</p>}
        </div>
      ))}
      {needs && a.status !== "executed" && (
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={checked} onCheckedChange={(v) => onChecked(v === true)} data-testid="confirm-flags" /> I have checked this</label>
      )}
    </div>
  );
}

function DocPicker({ a, value, onChange }: { a: NoteAction; value: string; onChange: (id: string, title: string) => void }) {
  const [q, setQ] = useState("");
  const candidates: { id: string; title: string }[] = a.payload.candidates ?? [];
  const search = useQuery({ queryKey: ["meeting-notes", "doc-targets", q], queryFn: ({ signal }) => meetingNotesApi.docTargets(q, signal), staleTime: 30_000, enabled: candidates.length !== 1 });
  const docs = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of [...candidates, ...(search.data?.docs ?? [])]) map.set(d.id, d.title);
    return [...map].map(([id, title]) => ({ id, title }));
  }, [candidates, search.data]);
  return (
    <div className="space-y-1.5">
      <Label className="text-xs" htmlFor={`doc-${a.id}`}>Add to this document</Label>
      <Select value={value} onValueChange={(id) => onChange(id, docs.find((d) => d.id === id)?.title ?? "")}>
        <SelectTrigger id={`doc-${a.id}`} data-testid="doc-select"><SelectValue placeholder="Choose a document" /></SelectTrigger>
        <SelectContent>{docs.map((d) => <SelectItem key={d.id} value={d.id}>{d.title}</SelectItem>)}</SelectContent>
      </Select>
      {candidates.length !== 1 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your documents" aria-label="Search your documents" className="h-8 text-sm" />}
    </div>
  );
}

/**
 * One proposed next action: what it is, what it rests on (timestamps that open the transcript), what will happen, anything to check first, and
 * Approve, Edit, Skip. Nothing here sends, books, quotes or edits anything until a person presses the button.
 */
export function ActionCard({ a, noteId, canWrite, onEvidence, adapter }: { a: NoteAction; noteId: string; canWrite: boolean; onEvidence: (ms: number) => void; adapter?: ActionAdapter }) {
  const [tz] = useViewerTimeZone();
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState<Record<string, any>>({});
  const [checked, setChecked] = useState(false);
  const [mode, setMode] = useState<"book" | "link">("link");
  const [slot, setSlot] = useState<string>("");
  const approveNote = useApproveAction(noteId);
  const skipNote = useSkipAction(noteId);
  const undoNote = useUndoAction(noteId);
  const refreshNote = useRefreshSlots(noteId);
  const approve = adapter?.approve ?? approveNote;
  const skip = adapter?.skip ?? skipNote;
  const undo = adapter?.undo ?? undoNote;
  const refresh = adapter?.refresh ?? refreshNote;
  const Icon = a.kind === "followup_message" && a.payload.channel === "linkedin" ? MessageSquareIcon : KIND_ICON[a.kind];
  const p = a.payload;
  const waiting = a.status === "proposed" || a.status === "failed";
  const set = (k: string, v: unknown) => setEdits((e) => ({ ...e, [k]: v }));
  const val = (k: string, fallback: unknown) => (k in edits ? edits[k] : fallback);

  useEffect(() => {
    if (a.kind === "next_meeting" && !slot && p.slots?.length && p.can_book) setMode("book");
  }, [a.kind, p.slots, p.can_book, slot]);

  const docChosen = a.kind === "sop_update" ? (edits.doc_id ?? p.doc_id ?? "") : "";
  const needsTick = a.flags.some((f) => f.severity === "check" && f.code !== "choose_doc");
  const blocked =
    (needsTick && !checked) ||
    (a.kind === "sop_update" && !docChosen) ||
    (a.kind === "next_meeting" && mode === "book" && !slot) ||
    (a.kind === "followup_message" && p.channel === "copy");

  const run = () => {
    const body: Record<string, unknown> = { ...edits };
    if (a.kind === "next_meeting") {
      body.mode = mode;
      if (mode === "book") body.slot_starts_at = slot;
    }
    approve.mutate(
      { id: a.id, body: { edits: Object.keys(body).length ? body : undefined, confirm_flags: needsTick ? checked : undefined } },
      { onSuccess: () => setEditing(false), onError: (e: any) => { if (e?.code === "slot_taken") refresh.mutate(a.id); } },
    );
  };

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(done);
    } catch {
      toast.error("Could not copy. Select the text and copy it by hand.");
    }
  };

  // ---- the preview of what will happen --------------------------------------------------------------------------------
  let preview: ReactNode = null;
  switch (a.kind) {
    case "task":
      preview = editing ? (
        <div className="space-y-3">
          <Field id={`t-${a.id}`} label="Title"><Input id={`t-${a.id}`} value={val("title", p.title)} onChange={(e) => set("title", e.target.value)} maxLength={200} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`d-${a.id}`} label="Due"><Input id={`d-${a.id}`} type="date" value={val("due_at", p.due_at) ? dateOnly(String(val("due_at", p.due_at))) : ""} onChange={(e) => set("due_at", e.target.value ? `${e.target.value}T17:00:00.000Z` : null)} /></Field>
            <Field id={`p-${a.id}`} label="Priority">
              <Select value={String(val("priority", p.priority ?? "") ?? "")} onValueChange={(v) => set("priority", v === "none" ? null : Number(v))}>
                <SelectTrigger id={`p-${a.id}`}><SelectValue placeholder="No priority" /></SelectTrigger>
                <SelectContent><SelectItem value="none">No priority</SelectItem>{PRIORITY.slice(1).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5 text-sm">
          {p.description && <p className="text-muted-foreground">{p.description}</p>}
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Tag>{p.due_at ? `Due ${longDate(dateOnly(p.due_at))}` : "No due date"}</Tag>
            {typeof p.priority === "number" && <Tag>{PRIORITY.find(([v]) => v === String(p.priority))?.[1] ?? "Priority"}</Tag>}
            <Tag>{adapter ? "Assigned to the owner of the record" : "Assigned to the person who held the call"}</Tag>
          </p>
        </div>
      );
      break;

    case "followup_message":
      preview = editing ? (
        <div className="space-y-3">
          {p.channel === "email" && <Field id={`s-${a.id}`} label="Subject"><Input id={`s-${a.id}`} value={val("subject", p.subject)} onChange={(e) => set("subject", e.target.value)} maxLength={150} /></Field>}
          <Field id={`b-${a.id}`} label="Message"><Textarea id={`b-${a.id}`} rows={9} value={val("body", p.body)} onChange={(e) => set("body", e.target.value)} maxLength={2500} /></Field>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Tag>{p.channel === "linkedin" ? "LinkedIn, in the review queue" : p.channel === "email" ? "Email draft in your inbox" : "Copy and send it yourself"}</Tag>
            {p.channel === "email" && <Tag>{p.to ? `To ${p.to}` : "No recipient yet"}</Tag>}
          </p>
          {p.subject && p.channel === "email" && <p className="text-sm font-medium">{p.subject}</p>}
          <Block className="max-h-56 overflow-y-auto whitespace-pre-wrap" ><span data-testid="draft-body">{p.body}</span></Block>
          <p className="text-xs text-muted-foreground">A draft only. It is never sent for you.</p>
        </div>
      );
      break;

    case "quotation":
      preview = (
        <div className="space-y-2">
          {(p.items as any[]).length > 0 ? (
            <ul className="divide-y rounded-md border text-sm" data-testid="quote-items">
              {(p.items as any[]).map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  {editing && <Checkbox aria-label={`Include ${i.name}`} checked={(edits.item_ids ?? (p.items as any[]).map((x) => x.id)).includes(i.id)} onCheckedChange={(v) => { const cur: string[] = edits.item_ids ?? (p.items as any[]).map((x) => x.id); set("item_ids", v === true ? [...new Set([...cur, i.id])] : cur.filter((x) => x !== i.id)); }} />}
                  <span className="min-w-0 flex-1">{i.name}{i.quantity > 1 ? ` x ${i.quantity}` : ""}</span>
                  <span className="tabular-nums">{i.amount_text}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">No price lines. You fill the prices in yourself.</p>}
          {editing ? (
            <Field id={`q-${a.id}`} label="Scope"><Textarea id={`q-${a.id}`} rows={3} value={val("scope_note", p.scope_note ?? "")} onChange={(e) => set("scope_note", e.target.value || null)} maxLength={600} /></Field>
          ) : p.scope_note ? <p className="text-sm text-muted-foreground">{p.scope_note}</p> : null}
          <p className="text-xs text-muted-foreground">Prices come only from your quotable pricing items. {p.template_title ? `Made from "${p.template_title}".` : "Made from the built-in starter."} Attached to {p.deal_title ? `the deal "${p.deal_title}"` : "the person"}.</p>
        </div>
      );
      break;

    case "next_meeting": {
      const slots: { starts_at: string; ends_at: string }[] = p.slots ?? [];
      preview = (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {p.purpose ? `${p.purpose}. ` : ""}{p.meeting_type_name} ({p.duration_min} min){p.when_text ? `, they said "${p.when_text}"` : ""}.
          </p>
          {waiting && (
            <fieldset className="space-y-1.5" data-testid="slots">
              <legend className="mb-1 text-xs font-medium">Free times for you, shown in {tz.replace(/_/g, " ")}</legend>
              {slots.length === 0 ? <p className="text-sm text-muted-foreground">No free times were found. You can still create a booking link.</p> : slots.map((s) => {
                const id = `${a.id}-${s.starts_at}`;
                return (
                  <label key={s.starts_at} htmlFor={id} className={cn("flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm", slot === s.starts_at ? "border-primary bg-primary/5" : "hover:bg-muted/40", !p.can_book && "cursor-not-allowed opacity-60")}>
                    <input id={id} type="radio" name={`slot-${a.id}`} className="accent-[hsl(var(--primary))]" disabled={!p.can_book} checked={slot === s.starts_at} onChange={() => { setSlot(s.starts_at); setMode("book"); }} />
                    <span className="tabular-nums">{formatInstant(Date.parse(s.starts_at), tz)}</span>
                  </label>
                );
              })}
              <Button variant="ghost" size="sm" className="h-7 px-2" disabled={refresh.isPending} onClick={() => { setSlot(""); refresh.mutate(a.id); }}>{refresh.isPending ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />} Find other times</Button>
            </fieldset>
          )}
          {waiting && !p.can_book && <p className="text-xs text-muted-foreground">Booking needs the attendee's email address to be confirmed. A booking link needs no email.</p>}
        </div>
      );
      break;
    }

    case "crm_update":
      preview = editing && ["note", "field", "expected_close", "create_deal"].includes(p.op) ? (
        p.op === "note" ? <Field id={`n-${a.id}`} label="Note"><Textarea id={`n-${a.id}`} rows={4} value={val("note", p.note)} onChange={(e) => set("note", e.target.value)} maxLength={1000} /></Field>
        : p.op === "field" ? <Field id={`f-${a.id}`} label={p.label}><Input id={`f-${a.id}`} value={String(val("field_value", p.value))} onChange={(e) => set("field_value", e.target.value)} maxLength={200} /></Field>
        : p.op === "expected_close" ? <Field id={`e-${a.id}`} label="Expected close"><Input id={`e-${a.id}`} type="date" value={val("expected_close", p.expected_close)} onChange={(e) => set("expected_close", e.target.value)} /></Field>
        : <Field id={`c-${a.id}`} label="Deal title"><Input id={`c-${a.id}`} value={val("title", p.title)} onChange={(e) => set("title", e.target.value)} maxLength={120} /></Field>
      ) : (
        <div className="space-y-1 text-sm">
          {p.op === "note" && <><p className="text-xs text-muted-foreground">Note on {p.entity_type === "deal" ? "the deal" : "the person"} {p.entity_label}</p><Block className="whitespace-pre-wrap">{p.note}</Block></>}
          {p.op === "stage" && <p>Move <span className="font-medium">{p.deal_title}</span> from <Tag>{p.from_stage_name ?? "its stage"}</Tag> to <Tag>{p.stage_name}</Tag></p>}
          {p.op === "expected_close" && <p>Set the expected close of <span className="font-medium">{p.deal_title}</span> to <Tag>{longDate(p.expected_close)}</Tag>{p.previous ? <> (now {longDate(p.previous)})</> : null}</p>}
          {p.op === "field" && <p>Set <span className="font-medium">{p.label}</span> on {p.person_name} to <Tag>{String(p.value)}</Tag></p>}
          {p.op === "create_deal" && <p>Create the deal <span className="font-medium">{p.title}</span> for {p.person_name}. No value is set.</p>}
        </div>
      );
      break;

    case "sop_update":
      preview = (
        <div className="space-y-3">
          {waiting ? <DocPicker a={a} value={docChosen} onChange={(id, title) => { set("doc_id", id); void title; }} /> : p.doc_title && <p className="text-xs text-muted-foreground">Document: {p.doc_title}</p>}
          <p className="text-sm text-muted-foreground">{p.rationale}</p>
          {editing ? (
            <Field id={`m-${a.id}`} label="Text to add"><Textarea id={`m-${a.id}`} rows={6} value={val("proposed_markdown", p.proposed_markdown)} onChange={(e) => set("proposed_markdown", e.target.value)} maxLength={3000} /></Field>
          ) : (
            <div className="rounded-md border-l-2 border-success bg-success-bg/40 px-3 py-2 text-sm leading-6" data-testid="diff-preview"><span className="mr-1.5 font-mono text-xs text-success-fg" aria-hidden>+</span><span className="whitespace-pre-wrap">{p.proposed_markdown}</span></div>
          )}
          <p className="text-xs text-muted-foreground">This adds a suggestion with a visible diff at the end of the document. The document does not change until someone accepts it.</p>
        </div>
      );
      break;

    case "knowledge_item":
      preview = editing ? (
        <div className="space-y-3">
          <Field id={`kt-${a.id}`} label="Title"><Input id={`kt-${a.id}`} value={val("title", p.title)} onChange={(e) => set("title", e.target.value)} maxLength={300} /></Field>
          <Field id={`kb-${a.id}`} label="Answer or guidance"><Textarea id={`kb-${a.id}`} rows={5} value={val("body", p.body)} onChange={(e) => set("body", e.target.value)} maxLength={1500} /></Field>
        </div>
      ) : (
        <div className="space-y-1.5">
          <p className="text-xs"><Tag>{p.item_kind === "faq" ? "FAQ" : "Objection"}</Tag></p>
          <Block className="whitespace-pre-wrap">{p.body}</Block>
          <p className="text-xs text-muted-foreground">Added switched off, so the bot does not use it until you review it and turn it on.</p>
        </div>
      );
      break;

    case "memory":
      preview = editing ? (
        <div className="space-y-3">
          <Field id={`mt-${a.id}`} label="Title"><Input id={`mt-${a.id}`} value={val("title", p.title)} onChange={(e) => set("title", e.target.value)} maxLength={120} /></Field>
          <Field id={`mb-${a.id}`} label="What to remember"><Textarea id={`mb-${a.id}`} rows={3} value={val("body", p.body)} onChange={(e) => set("body", e.target.value)} maxLength={500} /></Field>
        </div>
      ) : (
        <div className="space-y-1.5"><p className="text-sm text-muted-foreground">{p.body}</p><p className="text-xs text-muted-foreground">Private to you. It stays until you archive it.</p></div>
      );
      break;
  }

  // ---- after the decision -----------------------------------------------------------------------------------------------
  const link = resultLink(a);
  const linkPath: string | undefined = p.result?.link_path;
  const editable = a.kind !== "next_meeting" && !(a.kind === "followup_message" && p.channel === "copy");
  return (
    <li className={cn("rounded-lg border bg-card", !waiting && "bg-muted/20")} data-testid="action-card" data-kind={a.kind} data-status={a.status}>
      <div className="flex items-start gap-3 px-3.5 pt-3.5">
        <span aria-hidden className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground"><Icon className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h4 className="text-sm font-semibold leading-6">{a.title}</h4>
            {a.status === "executed" && !a.undone && <StatusBadge tone="success">Done</StatusBadge>}
            {a.undone && <StatusBadge tone="neutral">Undone</StatusBadge>}
            {a.status === "skipped" && <StatusBadge tone="neutral">Skipped</StatusBadge>}
            {a.status === "failed" && <StatusBadge tone="danger">Failed</StatusBadge>}
          </div>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>{a.label}</span>
            {adapter?.why}
            {!adapter && a.evidence.length > 0 && <><span aria-hidden>·</span><span>From the call</span><EvidenceChips ms={a.evidence.map((e) => e.ms)} onOpen={onEvidence} /></>}
          </p>
        </div>
      </div>

      <div className="space-y-3 px-3.5 pb-3.5 pt-3 sm:pl-[3.6rem]">
        {preview}
        {waiting && <Flags a={a} checked={checked} onChecked={setChecked} />}
        {a.status === "failed" && a.error && <p className="text-sm text-danger-fg" role="alert">{a.error}</p>}

        {a.status === "executed" && (
          <div className="space-y-1.5 text-sm" data-testid="executed">
            {linkPath && (
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 max-w-full truncate rounded bg-muted px-1.5 py-0.5 text-xs">{`${window.location.origin}${linkPath}`}</code>
                <Button variant="outline" size="sm" className="h-7" onClick={() => copy(`${window.location.origin}${linkPath}`, "Link copied")}><CopyIcon /> Copy link</Button>
              </div>
            )}
            {a.kind === "next_meeting" && p.result?.starts_at && <p className="flex items-center gap-1.5 text-success-fg"><CheckIcon className="size-4" aria-hidden /> Booked for {formatInstant(Date.parse(p.result.starts_at), tz)}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {link && !a.undone && <Button asChild variant="link" size="sm" className="h-auto p-0"><Link to={link.to}>{link.label}</Link></Button>}
              {a.undoable && canWrite && (
                <Button variant="ghost" size="sm" className="h-7 px-2" disabled={undo.isPending} onClick={() => undo.mutate(a.id)}>{undo.isPending ? <Loader2Icon className="animate-spin" /> : <Undo2Icon />} Undo</Button>
              )}
            </div>
          </div>
        )}

        {waiting && canWrite && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {!(a.kind === "followup_message" && p.channel === "copy") && (
              <Button size="sm" disabled={blocked || approve.isPending} onClick={run} data-testid="approve">
                {approve.isPending ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
                {a.status === "failed" ? "Try again" : editing ? "Approve with changes" : a.kind === "next_meeting" && mode === "book" ? "Book this time" : APPROVE_LABEL[a.kind]}
              </Button>
            )}
            {a.kind === "next_meeting" && mode === "book" && (
              <Button size="sm" variant="outline" disabled={approve.isPending} onClick={() => { setMode("link"); approve.mutate({ id: a.id, body: { edits: { mode: "link" } } }); }}>Create booking link instead</Button>
            )}
            {editable && (editing ? <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setEdits({}); }}>Cancel</Button> : <Button size="sm" variant="outline" onClick={() => setEditing(true)}><PencilIcon /> Edit</Button>)}
            {a.kind === "followup_message" && p.channel === "copy" && <Button size="sm" variant="outline" onClick={() => copy(`${p.subject ? `${p.subject}\n\n` : ""}${p.body}`, "Message copied")}><CopyIcon /> Copy text</Button>}
            <Button size="sm" variant="ghost" disabled={skip.isPending} onClick={() => skip.mutate(a.id)} data-testid="skip">Skip</Button>
          </div>
        )}
      </div>
    </li>
  );
}
