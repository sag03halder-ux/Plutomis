"use client";

import { useRef } from "react";
import { BracesIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Step, StepKind } from "@/lib/api/playbooks-api";
import { STEP_INFO, VARIABLES, stepLabel } from "./format";

export const NEW_STEP: Record<StepKind, Step> = {
  create_task: { kind: "create_task", title: "", due_in_days: 2 },
  followup_message_draft: { kind: "followup_message_draft", subject: "", body: "", style: "voice" },
  crm_update: { kind: "crm_update", op: "note", note: "" },
  next_meeting_proposal: { kind: "next_meeting_proposal", purpose: "" },
  create_quote_doc: { kind: "create_quote_doc", item_titles: [], scope_note: "" },
  sop_suggestion: { kind: "sop_suggestion", proposed_markdown: "", rationale: "" },
  memory_proposal: { kind: "memory_proposal", title: "", body: "" },
};

/** A text box with "Insert a detail": the placeholders are filled from your records when the step is made, never from anything a lead wrote. */
function VarField({ id, label, value, onChange, rows, max, placeholder, vars = true }: { id: string; label: string; value: string; onChange: (v: string) => void; rows?: number; max: number; placeholder?: string; vars?: boolean }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const insert = (v: string) => {
    const el = ref.current;
    const tag = `{{${v}}}`;
    if (!el) return onChange(`${value}${tag}`);
    const s = el.selectionStart ?? value.length;
    const e = el.selectionEnd ?? value.length;
    onChange(`${value.slice(0, s)}${tag}${value.slice(e)}`);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + tag.length, s + tag.length); });
  };
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id} className="text-xs">{label}</Label>
        {vars && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs text-muted-foreground"><BracesIcon className="size-3" /> Insert a detail</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-64 overflow-y-auto">
              {VARIABLES.map((v) => <DropdownMenuItem key={v.id} onSelect={() => insert(v.id)}>{v.label} <span className="ml-auto pl-3 font-mono text-[11px] text-muted-foreground">{`{{${v.id}}}`}</span></DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {rows ? (
        <Textarea id={id} ref={ref as any} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} maxLength={max} placeholder={placeholder} />
      ) : (
        <Input id={id} ref={ref as any} value={value} onChange={(e) => onChange(e.target.value)} maxLength={max} placeholder={placeholder} />
      )}
    </div>
  );
}

export function StepEditor({ idx, step, onChange, onRemove, stageNames, fieldLabels }: { idx: number; step: Step; onChange: (s: Step) => void; onRemove: () => void; stageNames: string[]; fieldLabels: string[] }) {
  const Icon = STEP_INFO[step.kind].icon;
  const id = (k: string) => `step-${idx}-${k}`;
  const s = step as any;
  const set = (patch: Record<string, unknown>) => onChange({ ...s, ...patch } as Step);
  return (
    <li className="space-y-3 rounded-lg border bg-muted/20 p-3" data-testid="step-editor">
      <div className="flex items-center gap-2">
        <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted"><Icon className="size-3.5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{idx + 1}. {stepLabel(step)}</p>
          <p className="text-xs text-muted-foreground">{STEP_INFO[step.kind].hint}</p>
        </div>
        <Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground" onClick={onRemove} aria-label={`Remove step ${idx + 1}`}><Trash2Icon className="size-4" /></Button>
      </div>

      {step.kind === "create_task" && (
        <div className="space-y-3">
          <VarField id={id("title")} label="Task title" value={s.title} onChange={(v) => set({ title: v })} max={160} placeholder="Prepare for the call with {{full_name}}" />
          <VarField id={id("desc")} label="Details (optional)" value={s.description ?? ""} onChange={(v) => set({ description: v || undefined })} max={600} rows={2} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={id("due")} className="text-xs">Due in (days)</Label>
              <Input id={id("due")} type="number" min={0} max={60} value={s.due_in_days ?? 2} onChange={(e) => set({ due_in_days: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={id("prio")} className="text-xs">Priority</Label>
              <Select value={s.priority ?? "none"} onValueChange={(v) => set({ priority: v === "none" ? undefined : v })}>
                <SelectTrigger id={id("prio")}><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="none">No priority</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="medium">Medium</SelectItem><SelectItem value="low">Low</SelectItem></SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Assigned to the owner of the deal or meeting.</p>
        </div>
      )}

      {step.kind === "followup_message_draft" && (
        <div className="space-y-3">
          <VarField id={id("sub")} label="Subject (email only)" value={s.subject ?? ""} onChange={(v) => set({ subject: v || undefined })} max={150} />
          <VarField id={id("body")} label="Message" value={s.body} onChange={(v) => set({ body: v })} max={1500} rows={6} placeholder="Hi {{first_name}}, thank you for your time today..." />
          <div className="space-y-1">
            <Label htmlFor={id("style")} className="text-xs">How it is written</Label>
            <Select value={s.style ?? "voice"} onValueChange={(v) => set({ style: v })}>
              <SelectTrigger id={id("style")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="voice">Rephrase in my voice</SelectItem>
                <SelectItem value="template">Use my text as it is</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">It becomes an email draft in your inbox, or a draft in the Bot review queue, or text to copy. It is never sent for you, and a person on a do-not-contact list gets none.</p>
          </div>
        </div>
      )}

      {step.kind === "crm_update" && (
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor={id("op")} className="text-xs">What to change</Label>
            <Select value={s.op} onValueChange={(op) => onChange(op === "note" ? { kind: "crm_update", op: "note", note: "" } : op === "field" ? { kind: "crm_update", op: "field", field_label: fieldLabels[0] ?? "", value: "" } : op === "stage" ? { kind: "crm_update", op: "stage", stage_name: stageNames[1] ?? stageNames[0] ?? "" } : { kind: "crm_update", op: "next_step_date", in_days: 7 })}>
              <SelectTrigger id={id("op")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="note">Add a note</SelectItem><SelectItem value="field">Set a field on the person</SelectItem><SelectItem value="stage">Move the deal to a stage</SelectItem><SelectItem value="next_step_date">Set the next step date</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {s.op === "note" && <VarField id={id("note")} label="Note" value={s.note} onChange={(v) => set({ note: v })} max={600} rows={3} />}
          {s.op === "field" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={id("fl")} className="text-xs">Field</Label>
                {fieldLabels.length ? (
                  <Select value={s.field_label} onValueChange={(v) => set({ field_label: v })}><SelectTrigger id={id("fl")}><SelectValue placeholder="Choose a field" /></SelectTrigger><SelectContent>{fieldLabels.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent></Select>
                ) : <Input id={id("fl")} value={s.field_label} onChange={(e) => set({ field_label: e.target.value })} placeholder="Field name" maxLength={80} />}
              </div>
              <VarField id={id("fv")} label="Value" value={s.value} onChange={(v) => set({ value: v })} max={200} />
            </div>
          )}
          {s.op === "stage" && (
            <div className="space-y-1">
              <Label htmlFor={id("st")} className="text-xs">Stage</Label>
              {stageNames.length ? (
                <Select value={s.stage_name} onValueChange={(v) => set({ stage_name: v })}><SelectTrigger id={id("st")}><SelectValue placeholder="Choose a stage" /></SelectTrigger><SelectContent>{stageNames.map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent></Select>
              ) : <Input id={id("st")} value={s.stage_name} onChange={(e) => set({ stage_name: e.target.value })} maxLength={80} />}
              <p className="text-xs text-muted-foreground">Only open stages. A stage move always waits for your click.</p>
            </div>
          )}
          {s.op === "next_step_date" && (
            <div className="space-y-1">
              <Label htmlFor={id("nd")} className="text-xs">In how many days</Label>
              <Input id={id("nd")} type="number" min={1} max={365} value={s.in_days} onChange={(e) => set({ in_days: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })} />
              <p className="text-xs text-muted-foreground">Sets the expected close date of the deal.</p>
            </div>
          )}
        </div>
      )}

      {step.kind === "next_meeting_proposal" && (
        <div className="space-y-3">
          <VarField id={id("purpose")} label="What the next meeting is for (optional)" value={s.purpose ?? ""} onChange={(v) => set({ purpose: v || undefined })} max={200} />
          <p className="text-xs text-muted-foreground">Up to three free times from your calendar, or a one-use booking link. A plain approve makes the link. Booking a time needs a confirmed email address and your choice of a time.</p>
        </div>
      )}

      {step.kind === "create_quote_doc" && (
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor={id("items")} className="text-xs">Price items to list (one per line, exactly as in your pricing items)</Label>
            <Textarea id={id("items")} rows={3} value={(s.item_titles ?? []).join("\n")} onChange={(e) => set({ item_titles: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 10) })} placeholder="Starter plan" />
            <p className="text-xs text-muted-foreground">Only items you marked as quotable are used. With none, the quote has no price lines and you fill them in.</p>
          </div>
          <VarField id={id("scope")} label="Scope (optional)" value={s.scope_note ?? ""} onChange={(v) => set({ scope_note: v || undefined })} max={600} rows={2} />
        </div>
      )}

      {step.kind === "sop_suggestion" && (
        <div className="space-y-3">
          <VarField id={id("md")} label="Text to add" value={s.proposed_markdown} onChange={(v) => set({ proposed_markdown: v })} max={3000} rows={4} />
          <VarField id={id("why")} label="Why" value={s.rationale} onChange={(v) => set({ rationale: v })} max={300} />
          <p className="text-xs text-muted-foreground">You choose the document when you approve it.</p>
        </div>
      )}

      {step.kind === "memory_proposal" && (
        <div className="space-y-3">
          <VarField id={id("mt")} label="Title" value={s.title} onChange={(v) => set({ title: v })} max={120} />
          <VarField id={id("mb")} label="What to remember" value={s.body} onChange={(v) => set({ body: v })} max={500} rows={2} />
        </div>
      )}
    </li>
  );
}
