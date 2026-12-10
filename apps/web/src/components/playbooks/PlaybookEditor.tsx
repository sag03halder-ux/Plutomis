"use client";

import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeftIcon, FlaskConicalIcon, HistoryIcon, InfoIcon, Loader2Icon, PencilIcon, PlusIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog, EmptyState, SectionCard, StatusBadge, Tag, type Tone } from "@/components/ds";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useDeletePlaybook, useDeleteRule, usePlaybook, useSaveRule, useSetStatus, useUpdatePlaybook } from "@/hooks/usePlaybooks";
import { playbooksErrorMessage, type Playbook, type Rule } from "@/lib/api/playbooks-api";
import { cn } from "@/lib/utils";
import { AUTONOMY_LABEL, relTime, ruleToBody } from "./format";
import { RuleDialog } from "./RuleDialog";
import { RuleReviewCard, SourceQuote } from "./RuleReview";
import { RunHistory } from "./RunHistory";
import { TestDialog } from "./TestDialog";

export const STATUS_TONE: Record<Playbook["status"], { tone: Tone; label: string }> = { on: { tone: "success", label: "On" }, off: { tone: "neutral", label: "Off" }, draft: { tone: "neutral", label: "Draft" } };

/** "When this runs", in sentences: the trigger and its timing, the conditions, the steps, who approves, and the limits. */
function WhenThisRuns({ rule }: { rule: Rule }) {
  return (
    <div className="space-y-2 rounded-md border bg-muted/30 px-4 py-3 text-sm leading-6" data-testid="when-this-runs">
      <p><span className="font-medium">When this runs.</span> {rule.when} It runs {rule.delay_text}.</p>
      {rule.conditions_text.length > 0 && <p><span className="font-medium">Only when</span> {rule.conditions_text.join(", and ")}.</p>}
      <div><span className="font-medium">Then it proposes:</span><ol className="mt-1 list-decimal space-y-0.5 pl-5">{rule.actions_text.map((t, i) => <li key={i}>{t}</li>)}</ol></div>
      <p><span className="font-medium">Who approves.</span> {rule.autonomy_text}</p>
      <p className="text-muted-foreground">It does not run again for the same lead or deal within {rule.cooldown_hours} hour{rule.cooldown_hours === 1 ? "" : "s"}, and at most {rule.max_per_lead_per_week} time{rule.max_per_lead_per_week === 1 ? "" : "s"} per lead per week. Nothing is ever sent or booked by a playbook on its own.</p>
      {rule.source && <SourceQuote rule={rule} />}
    </div>
  );
}

function RulesTable({ pb, canEdit, onEdit, onDelete }: { pb: Playbook; canEdit: boolean; onEdit: (r: Rule) => void; onDelete: (r: Rule) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const save = useSaveRule(pb.id);
  const rules = (pb.rules ?? []).filter((r) => r.review_state === "accepted");
  const toggle = (r: Rule, enabled: boolean) => save.mutate({ ruleId: r.id, body: { ...ruleToBody(r), enabled } as any });
  if (rules.length === 0) return null;
  return (
    <>
      {/* wide screens: one table. The trigger, its timing and the conditions share the first column so the table reads at the width the settings page has */}
      <div className="hidden overflow-hidden rounded-lg border md:block">
        <table className="w-full table-fixed text-sm" data-testid="rules-table">
          <colgroup><col className="w-[31%]" /><col className="w-[29%]" /><col className="w-[19%]" /><col className="w-[10%]" /><col className="w-[11%]" /></colgroup>
          <thead className="bg-muted/40 text-left text-xs font-medium text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2.5">When, and only when</th><th scope="col" className="px-3 py-2.5">Then it proposes</th><th scope="col" className="px-3 py-2.5">Who approves</th>
              <th scope="col" className="px-3 py-2.5">Cooldown</th><th scope="col" className="px-2 py-2.5 text-right"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rules.map((r) => (
              <Fragment key={r.id}>
                <tr className={cn("align-top", !r.enabled && "opacity-60")} data-testid="rule-row">
                  <td className="px-4 py-3">
                    <div className="flex items-start gap-2">
                      <p className="min-w-0 flex-1 font-medium leading-5">{r.title}</p>
                      <Switch className="mt-0.5 shrink-0" checked={r.enabled} disabled={!canEdit || save.isPending} onCheckedChange={(v) => toggle(r, v)} aria-label={`${r.title} is ${r.enabled ? "on" : "off"}`} />
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{r.trigger_label}, {r.delay_text}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{r.conditions_text.length ? `Only when ${r.conditions_text.join("; ")}` : "Always, no conditions"}</p>
                    {r.sop_changed && <p className="mt-1"><StatusBadge tone="warning">SOP changed since this rule was made</StatusBadge></p>}
                  </td>
                  <td className="px-3 py-3"><ul className="space-y-1">{r.actions_text.map((t, i) => <li key={i} className="line-clamp-2 leading-5">{t}</li>)}</ul></td>
                  <td className="px-3 py-3"><Tag>{AUTONOMY_LABEL[r.autonomy]}</Tag><p className="mt-1 text-xs text-muted-foreground">{r.who_approves}</p></td>
                  <td className="px-3 py-3 text-muted-foreground">{r.cooldown_hours} h<br /><span className="whitespace-nowrap text-xs">max {r.max_per_lead_per_week}/week</span></td>
                  <td className="px-2 py-3">
                    <div className="flex items-center justify-end">
                      <Button variant="ghost" size="icon" className="size-7" aria-label={`When ${r.title} runs`} aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}><InfoIcon className="size-4" /></Button>
                      {canEdit && <Button variant="ghost" size="icon" className="size-7" aria-label={`Edit ${r.title}`} onClick={() => onEdit(r)}><PencilIcon className="size-4" /></Button>}
                      {canEdit && <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label={`Delete ${r.title}`} onClick={() => onDelete(r)}><Trash2Icon className="size-4" /></Button>}
                    </div>
                  </td>
                </tr>
                {open === r.id && <tr><td colSpan={5} className="bg-muted/10 px-4 py-3"><WhenThisRuns rule={r} /></td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {/* phones: one card per rule */}
      <ul className="space-y-3 md:hidden" data-testid="rules-cards">
        {rules.map((r) => (
          <li key={r.id} className={cn("space-y-3 rounded-lg border bg-card p-4", !r.enabled && "opacity-60")}>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1"><p className="font-medium">{r.title}</p><p className="text-xs text-muted-foreground">{r.trigger_label}, {r.delay_text}</p></div>
              <Switch checked={r.enabled} disabled={!canEdit || save.isPending} onCheckedChange={(v) => toggle(r, v)} aria-label={`${r.title} is ${r.enabled ? "on" : "off"}`} />
            </div>
            {r.sop_changed && <StatusBadge tone="warning">SOP changed since this rule was made</StatusBadge>}
            <ul className="space-y-0.5 text-sm">{r.actions_text.map((t, i) => <li key={i}>{t}</li>)}</ul>
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Tag>{AUTONOMY_LABEL[r.autonomy]}</Tag> {r.who_approves}</p>
            {r.conditions_text.length > 0 && <p className="text-xs text-muted-foreground">Only when {r.conditions_text.join("; ")}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}><InfoIcon /> When this runs</Button>
              {canEdit && <Button variant="outline" size="sm" onClick={() => onEdit(r)}><PencilIcon /> Edit</Button>}
              {canEdit && <Button variant="ghost" size="sm" onClick={() => onDelete(r)} aria-label={`Delete ${r.title}`}><Trash2Icon /></Button>}
            </div>
            {open === r.id && <WhenThisRuns rule={r} />}
          </li>
        ))}
      </ul>
    </>
  );
}

function RenameDialog({ pb, open, onOpenChange }: { pb: Playbook; open: boolean; onOpenChange: (o: boolean) => void }) {
  const update = useUpdatePlaybook(pb.id);
  const [name, setName] = useState(pb.name);
  const [desc, setDesc] = useState(pb.description ?? "");
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (o) { setName(pb.name); setDesc(pb.description ?? ""); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Name and description</DialogTitle><DialogDescription>So you and your team know what this playbook is for.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="pb-name" className="text-xs">Name</Label><Input id="pb-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="pb-desc" className="text-xs">Description</Label><Textarea id="pb-desc" rows={3} value={desc} maxLength={600} onChange={(e) => setDesc(e.target.value)} /></div>
        </div>
        <DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={!name.trim() || update.isPending} onClick={() => update.mutate({ name: name.trim(), description: desc.trim() || null, revision: pb.revision }, { onSuccess: () => onOpenChange(false) })}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PlaybookEditor({ id, canEdit, onBack, onDeleted }: { id: string; canEdit: boolean; onBack: () => void; onDeleted: () => void }) {
  const q = usePlaybook(id);
  const setStatus = useSetStatus(id);
  const save = useSaveRule(id);
  const del = useDeleteRule(id);
  const delPb = useDeletePlaybook();
  const [tab, setTab] = useState<"rules" | "history">("rules");
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (q.isPending) return <div className="space-y-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-48 w-full" /></div>;
  if (q.isError) return <EmptyState variant="error" title="This playbook could not be loaded" description="It may have been deleted." action={{ label: "Try again", onClick: () => void q.refetch() }} secondary={{ label: "Back to playbooks", onClick: onBack }} />;
  const pb = q.data.playbook;
  const review = (pb.rules ?? []).filter((r) => r.review_state === "needs_review");
  const accepted = (pb.rules ?? []).filter((r) => r.review_state === "accepted");
  const st = STATUS_TONE[pb.status];
  const turn = (on: boolean) => setStatus.mutate({ status: on ? "on" : "off", revision: pb.revision });

  return (
    <div className="space-y-5" data-testid="playbook-editor">
      <Button variant="ghost" size="sm" className="-ml-2 h-8 gap-1 px-2 text-muted-foreground" onClick={onBack}><ArrowLeftIcon /> All playbooks</Button>
      <header className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-72">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xl font-semibold leading-7">{pb.name}</h3>
            <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
            {pb.ai_created && <Tag><SparklesIcon aria-hidden className="size-3" /> AI-created</Tag>}
            {pb.source === "sop" && <Tag>From your SOPs</Tag>}
            {pb.source === "template" && <Tag>From the library</Tag>}
            {canEdit && <Button variant="ghost" size="icon" className="size-7" aria-label="Rename" onClick={() => setRenaming(true)}><PencilIcon className="size-3.5" /></Button>}
          </div>
          {pb.description && <p className="mt-1 text-sm text-muted-foreground">{pb.description}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {pb.scope.type === "workspace" ? "For the whole workspace" : `For ${pb.scope.type} ${pb.scope.name ?? "(removed)"}`} · last ran {relTime(pb.last_triggered_at)} · {pb.waiting > 0 ? <Link className="underline underline-offset-2" to="/settings?tab=playbooks&view=inbox">{pb.waiting} waiting for you</Link> : "nothing waiting"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setTesting(true)} data-testid="open-test"><FlaskConicalIcon /> Test with a recent lead</Button>
          <label className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
            <Switch checked={pb.status === "on"} disabled={!canEdit || setStatus.isPending} onCheckedChange={turn} aria-label={`Playbook is ${pb.status === "on" ? "on" : "off"}`} data-testid="status-switch" />
            {pb.status === "on" ? "On" : "Switch on"}
          </label>
        </div>
      </header>

      {pb.status !== "on" && accepted.length > 0 && review.length === 0 && (
        <Alert><InfoIcon className="size-4" /><AlertTitle>This playbook is {pb.status === "draft" ? "a draft" : "off"}</AlertTitle><AlertDescription>It does nothing until you switch it on, and then it only reacts to what happens from that moment. Try it first with a recent lead.</AlertDescription></Alert>
      )}
      {pb.sop_changed && (
        <Alert variant="default" data-testid="sop-changed-banner"><InfoIcon className="size-4" /><AlertTitle>An SOP changed since these rules were made</AlertTitle><AlertDescription>Check the rules marked below against the document, then edit them if the process changed.</AlertDescription></Alert>
      )}

      {review.length > 0 && (
        <SectionCard title={<span className="flex items-center gap-2">Waiting for your review <span className="text-sm font-normal text-muted-foreground">({review.length})</span></span>} description="These rules were made from your SOPs. Accept, edit or dismiss each one. The playbook cannot be switched on until you have." contentClassName="space-y-3">
          {review.map((r) => <RuleReviewCard key={r.id} playbook={pb} rule={r} canEdit={canEdit} />)}
        </SectionCard>
      )}

      <div role="tablist" aria-label="Playbook" className="flex gap-1 border-b">
        {([["rules", `Rules (${accepted.length})`], ["history", "History"]] as const).map(([k, label]) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)} className={cn("-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors", tab === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {k === "history" && <HistoryIcon className="size-3.5" aria-hidden />}{label}
          </button>
        ))}
      </div>

      {tab === "history" ? (
        <RunHistory playbookId={pb.id} />
      ) : (
        <div className="space-y-4">
          {accepted.length === 0 && review.length > 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Rules you accept show here, in a table you can edit.</p>
          ) : accepted.length === 0 ? (
            <EmptyState title="No rules yet" description="A rule says: when this happens, propose these next steps. Add one, or start from a template in the library." action={canEdit ? { label: "Add a rule", onClick: () => { setError(null); setEditing("new"); } } : undefined} />
          ) : (
            <RulesTable pb={pb} canEdit={canEdit} onEdit={(r) => { setError(null); setEditing(r); }} onDelete={setRemoving} />
          )}
          {canEdit && accepted.length > 0 && <Button variant="outline" size="sm" onClick={() => { setError(null); setEditing("new"); }} disabled={(pb.rules?.length ?? 0) >= 12}><PlusIcon /> Add a rule</Button>}
          {canEdit && (
            <div className="pt-4">
              <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setDeleting(true)}><Trash2Icon /> Delete this playbook</Button>
            </div>
          )}
        </div>
      )}

      <RuleDialog
        open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} rule={editing && editing !== "new" ? editing : null} canEdit={canEdit} saving={save.isPending} error={error}
        onSave={(body) => save.mutate({ ruleId: editing && editing !== "new" ? editing.id : undefined, body }, { onSuccess: () => setEditing(null), onError: (e) => setError(playbooksErrorMessage(e)) })}
      />
      <TestDialog playbookId={pb.id} open={testing} onOpenChange={setTesting} />
      <RenameDialog pb={pb} open={renaming} onOpenChange={setRenaming} />
      <ConfirmDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title={`Remove the rule "${removing?.title ?? ""}"?`} description="Suggestions it already made stay in your inbox." confirmLabel="Remove rule" destructive onConfirm={async () => { await del.mutateAsync(removing!.id); }} />
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={`Delete "${pb.name}"?`} description={pb.status === "on" ? "Switch it off first. A playbook that is on cannot be deleted." : "Its rules and history are deleted with it. Things it already did stay as they are."} confirmLabel="Delete playbook" destructive onConfirm={async () => { await delPb.mutateAsync(pb.id); onDeleted(); }} />
      {setStatus.isPending && <p className="sr-only" role="status"><Loader2Icon className="animate-spin" /> Saving</p>}
    </div>
  );
}
