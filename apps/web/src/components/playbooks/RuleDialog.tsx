"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2Icon, PlusIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { useDashboardCampaigns } from "@/hooks/useDashboard";
import { usePipelines, usePropertyDefinitions } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import type { Autonomy, Conditions, Rule, RuleBody, Step, StepKind, Trigger } from "@/lib/api/playbooks-api";
import { AUTONOMY_HELP, AUTONOMY_LABEL, DEAL_OR_MEETING_TRIGGERS, STEP_INFO, TRIGGER_GROUPS, TRIGGER_INFO, ruleToBody, splitMinutes, toMinutes } from "./format";
import { NEW_STEP, StepEditor } from "./StepEditor";

const SOURCES = [["campaign", "A campaign"], ["lead_sheet", "A lead sheet"], ["manual", "Added by hand"], ["booking_page", "Booking page"], ["bot", "The reply bot"], ["link_only", "A booking link"]] as const;
const DEFAULT_COOLDOWN: Partial<Record<Trigger, number>> = { deal_stalled: 24 * 14, deal_stage_changed: 1, lead_interested: 72 };

function Checklist({ label, options, value, onChange, empty }: { label: string; options: { id: string; label: string }[]; value: string[] | undefined; onChange: (v: string[] | undefined) => void; empty: string }) {
  const sel = value ?? [];
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-medium">{label}</legend>
      {options.length === 0 ? <p className="text-xs text-muted-foreground">{empty}</p> : (
        <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border p-2">
          {options.map((o) => (
            <label key={o.id} className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={sel.includes(o.id)} onCheckedChange={(v) => { const next = v === true ? [...sel, o.id].slice(0, 10) : sel.filter((x) => x !== o.id); onChange(next.length ? next : undefined); }} />
              <span className="min-w-0 truncate">{o.label}</span>
            </label>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{sel.length ? `${sel.length} chosen` : "Any"}</p>
    </fieldset>
  );
}

const blank = (): RuleBody => ({ title: "", trigger: "meeting_booked", conditions: {}, actions: [{ ...NEW_STEP.create_task }], autonomy: "suggest", cooldown_hours: 24, max_per_lead_per_week: 3, delay_minutes: 0, enabled: true });

/** Add or edit one rule: when it runs, only when, then propose, who approves, limits. Errors from the server are shown on top in plain words. */
export function RuleDialog({ open, onOpenChange, rule, canEdit, saving, error, onSave, accept }: { open: boolean; onOpenChange: (o: boolean) => void; rule: Rule | null; canEdit: boolean; saving: boolean; error: string | null; onSave: (b: RuleBody) => void; accept?: boolean }) {
  const [d, setD] = useState<RuleBody>(blank());
  const [unit, setUnit] = useState<"minutes" | "hours" | "days">("minutes");
  const [amount, setAmount] = useState(0);
  const [showCond, setShowCond] = useState(false);
  useEffect(() => {
    if (!open) return;
    const b = rule ? (ruleToBody(rule) as RuleBody) : blank();
    setD(b);
    const s = splitMinutes(b.delay_minutes ?? 0);
    setUnit(s.unit);
    setAmount(s.n);
    setShowCond(Object.keys(b.conditions ?? {}).length > 0);
  }, [open, rule]);

  const campaigns = useDashboardCampaigns();
  const profile = useBusinessProfile();
  const pipelines = usePipelines();
  const members = useWorkspaceMembers();
  const people = usePropertyDefinitions("person");
  const stages = useMemo(() => (pipelines.data ?? []).flatMap((p) => p.stages.map((s) => ({ id: s.id, label: (pipelines.data?.length ?? 0) > 1 ? `${p.name}: ${s.name}` : s.name, name: s.name, kind: s.kind }))), [pipelines.data]);
  const openStageNames = useMemo(() => [...new Set(stages.filter((s) => s.kind === "open").map((s) => s.name))], [stages]);
  const fieldLabels = useMemo(() => (people.data ?? []).filter((p) => p.agent_writable && !p.is_multi && (p.data_type === "text" || p.data_type === "number")).map((p) => p.label), [people.data]);

  const set = (patch: Partial<RuleBody>) => setD((x) => ({ ...x, ...patch }));
  const cond = (patch: Partial<Conditions>) => setD((x) => {
    const next: Record<string, unknown> = { ...(x.conditions ?? {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined || (Array.isArray(next[k]) && (next[k] as unknown[]).length === 0)) delete next[k];
    return { ...x, conditions: next as Conditions };
  });
  const reminder = d.trigger === "meeting_reminder_due";
  const delayMinutes = toMinutes(amount, unit);
  const ready = d.title.trim().length > 0 && d.actions.length > 0;
  const days = Math.round((d.conditions?.hours_since_last_touch_min ?? 0) / 24);
  const dealOnly = !DEAL_OR_MEETING_TRIGGERS.includes(d.trigger);
  const changeTrigger = (t: Trigger) => {
    set({ trigger: t, cooldown_hours: DEFAULT_COOLDOWN[t] ?? d.cooldown_hours });
    if (t === "meeting_reminder_due" && delayMinutes < 5) { setUnit("hours"); setAmount(2); }
    if (t === "deal_stalled" && !d.conditions?.hours_since_last_touch_min) cond({ hours_since_last_touch_min: 24 * 14 });
    if (dealOnly || !DEAL_OR_MEETING_TRIGGERS.includes(t)) set({ actions: d.actions.filter((a) => !(a.kind === "crm_update" && (a.op === "stage" || a.op === "next_step_date"))) });
  };
  const addStep = (k: StepKind) => set({ actions: [...d.actions, { ...NEW_STEP[k] } as Step].slice(0, 6) });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto" data-testid="rule-dialog">
        <DialogHeader>
          <DialogTitle>{rule ? (accept ? "Review this rule" : "Edit rule") : "Add a rule"}</DialogTitle>
          <DialogDescription>When something happens, a playbook proposes next steps. It never sends or books by itself.</DialogDescription>
        </DialogHeader>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (ready) onSave({ ...d, delay_minutes: delayMinutes, actions: d.actions }); }}>
          <div className="space-y-1.5">
            <Label htmlFor="rule-title" className="text-xs">Name of the rule</Label>
            <Input id="rule-title" value={d.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder="Confirmation draft" disabled={!canEdit} />
          </div>

          <section className="space-y-3" aria-label="When this runs">
            <h3 className="text-sm font-semibold">When this runs</h3>
            <div className="space-y-1.5">
              <Label htmlFor="rule-trigger" className="text-xs">Trigger</Label>
              <Select value={d.trigger} onValueChange={(v) => changeTrigger(v as Trigger)} disabled={!canEdit}>
                <SelectTrigger id="rule-trigger"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TRIGGER_GROUPS.filter((g) => g.label !== "Setup").map((g) => (
                    <SelectGroup key={g.label}><SelectLabel>{g.label}</SelectLabel>{g.items.map((i) => <SelectItem key={i.id} value={i.id}>{i.label}</SelectItem>)}</SelectGroup>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{TRIGGER_INFO[d.trigger].when}</p>
            </div>
            <div className="grid grid-cols-[1fr_auto] items-end gap-2 sm:max-w-sm">
              <div className="space-y-1.5">
                <Label htmlFor="rule-delay" className="text-xs">{reminder ? "How long before it starts" : "Wait before it runs"}</Label>
                <Input id="rule-delay" type="number" min={reminder ? 1 : 0} value={amount} onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))} disabled={!canEdit} />
              </div>
              <Select value={unit} onValueChange={(v) => setUnit(v as typeof unit)} disabled={!canEdit}>
                <SelectTrigger aria-label="Unit" className="w-28"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="minutes">minutes</SelectItem><SelectItem value="hours">hours</SelectItem><SelectItem value="days">days</SelectItem></SelectContent>
              </Select>
            </div>
            {reminder && <p className="text-xs text-muted-foreground">Between 5 minutes and 2 days before the meeting starts.</p>}
          </section>

          <section className="space-y-3" aria-label="Only when">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Only when <span className="font-normal text-muted-foreground">(optional)</span></h3>
              <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => setShowCond((v) => !v)} aria-expanded={showCond}>{showCond ? "Hide" : "Add conditions"}</Button>
            </div>
            {d.trigger === "deal_stalled" && (
              <div className="space-y-1.5 sm:max-w-xs">
                <Label htmlFor="cond-stalled" className="text-xs">A deal is quiet after (days without activity)</Label>
                <Input id="cond-stalled" type="number" min={1} max={365} value={days || ""} onChange={(e) => cond({ hours_since_last_touch_min: Math.max(1, Math.min(365, Number(e.target.value) || 1)) * 24 })} />
              </div>
            )}
            {showCond && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Checklist label="Audience segment" options={(profile.data?.segments ?? []).map((s) => ({ id: s.id, label: s.name }))} value={d.conditions?.segment_ids} onChange={(v) => cond({ segment_ids: v })} empty="No segments yet. Add them in Business profile." />
                <Checklist label="Campaign" options={((campaigns.data as any[]) ?? []).map((c) => ({ id: String(c.id), label: String(c.name || "Untitled campaign") }))} value={d.conditions?.campaign_ids} onChange={(v) => cond({ campaign_ids: v })} empty="No campaigns yet." />
                <Checklist label="Deal stage" options={stages.map((s) => ({ id: s.id, label: s.label }))} value={d.conditions?.deal_stage_ids} onChange={(v) => cond({ deal_stage_ids: v })} empty="No deal stages yet." />
                <Checklist label="Owner" options={(members.data ?? []).map((m) => ({ id: m.user_id, label: m.name }))} value={d.conditions?.owner_user_ids} onChange={(v) => cond({ owner_user_ids: v })} empty="No members found." />
                <fieldset className="space-y-1.5">
                  <legend className="text-xs font-medium">Where it came from</legend>
                  <div className="space-y-1 rounded-md border p-2">
                    {SOURCES.map(([id, label]) => (
                      <label key={id} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox checked={(d.conditions?.sources ?? []).includes(id)} onCheckedChange={(v) => { const cur = d.conditions?.sources ?? []; cond({ sources: v === true ? [...cur, id] : cur.filter((x) => x !== id) }); }} /> {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Deal value between</Label>
                    <div className="grid grid-cols-2 gap-2">
                      <Input type="number" min={0} aria-label="Lowest value" placeholder="From" value={d.conditions?.value_min ?? ""} onChange={(e) => cond({ value_min: e.target.value === "" ? undefined : Math.max(0, Number(e.target.value)) })} />
                      <Input type="number" min={0} aria-label="Highest value" placeholder="To" value={d.conditions?.value_max ?? ""} onChange={(e) => cond({ value_max: e.target.value === "" ? undefined : Math.max(0, Number(e.target.value)) })} />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cond-notes" className="text-xs">Call notes</Label>
                    <Select value={d.conditions?.has_meeting_notes === undefined ? "any" : d.conditions.has_meeting_notes ? "with" : "without"} onValueChange={(v) => cond({ has_meeting_notes: v === "any" ? undefined : v === "with" })}>
                      <SelectTrigger id="cond-notes"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="any">Does not matter</SelectItem><SelectItem value="with">There are call notes</SelectItem><SelectItem value="without">There are no call notes</SelectItem></SelectContent>
                    </Select>
                  </div>
                  {d.trigger !== "deal_stalled" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="cond-touch" className="text-xs">Nobody touched it for (days)</Label>
                      <Input id="cond-touch" type="number" min={0} max={365} placeholder="Any" value={d.conditions?.hours_since_last_touch_min !== undefined ? Math.round(d.conditions.hours_since_last_touch_min / 24) : ""} onChange={(e) => cond({ hours_since_last_touch_min: e.target.value === "" ? undefined : Math.max(0, Math.min(365, Number(e.target.value))) * 24 })} />
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          <section className="space-y-3" aria-label="Then propose">
            <h3 className="text-sm font-semibold">Then propose <span className="font-normal text-muted-foreground">(up to 6 steps)</span></h3>
            <ol className="space-y-3">
              {d.actions.map((a, i) => (
                <StepEditor key={i} idx={i} step={a} stageNames={openStageNames} fieldLabels={fieldLabels} onChange={(s) => set({ actions: d.actions.map((x, j) => (j === i ? s : x)) })} onRemove={() => set({ actions: d.actions.filter((_, j) => j !== i) })} />
              ))}
            </ol>
            {d.actions.length < 6 && canEdit && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button type="button" variant="outline" size="sm"><PlusIcon /> Add a step</Button></DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {(Object.keys(STEP_INFO) as StepKind[]).filter((k) => !(k === "crm_update" && false)).map((k) => {
                    const I = STEP_INFO[k].icon;
                    return <DropdownMenuItem key={k} onSelect={() => addStep(k)}><I className="size-4" /> {STEP_INFO[k].label}</DropdownMenuItem>;
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </section>

          <section className="space-y-3" aria-label="Who approves and limits">
            <h3 className="text-sm font-semibold">Who approves, and limits</h3>
            <div className="space-y-1.5">
              <Label htmlFor="rule-autonomy" className="text-xs">What happens to the steps</Label>
              <Select value={d.autonomy ?? "suggest"} onValueChange={(v) => set({ autonomy: v as Autonomy })} disabled={!canEdit}>
                <SelectTrigger id="rule-autonomy"><SelectValue /></SelectTrigger>
                <SelectContent>{(["suggest", "act_with_undo", "off"] as Autonomy[]).map((a) => <SelectItem key={a} value={a}>{AUTONOMY_LABEL[a]}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground" data-testid="autonomy-help">{AUTONOMY_HELP[d.autonomy ?? "suggest"]}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rule-cool" className="text-xs">Cooldown per lead or deal (hours)</Label>
                <Input id="rule-cool" type="number" min={0} max={2160} value={d.cooldown_hours ?? 24} onChange={(e) => set({ cooldown_hours: Math.max(0, Math.min(2160, Number(e.target.value) || 0)) })} disabled={!canEdit} />
                <p className="text-xs text-muted-foreground">It does not run again for the same record inside this time.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rule-week" className="text-xs">At most per lead per week</Label>
                <Input id="rule-week" type="number" min={1} max={50} value={d.max_per_lead_per_week ?? 3} onChange={(e) => set({ max_per_lead_per_week: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })} disabled={!canEdit} />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={d.enabled !== false} onCheckedChange={(v) => set({ enabled: v === true })} disabled={!canEdit} /> This rule is switched on</label>
          </section>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            {canEdit && <Button type="submit" disabled={!ready || saving} data-testid="save-rule">{saving && <Loader2Icon className="animate-spin" />} {accept ? "Accept with changes" : "Save rule"}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
