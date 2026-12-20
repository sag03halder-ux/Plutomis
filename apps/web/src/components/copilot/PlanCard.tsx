"use client";

/**
 * A Pluto plan for a big ask: ordered steps with what each creates or changes, its risk, the limits that apply and what it will NOT do.
 * The person approves the whole plan or step by step (an import that pulls leads from LinkedIn must be ticked on its own), watches it run,
 * and can undo the whole batch. Nothing here sends, starts or deletes: plans only make drafts and edit definitions.
 */

import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, Check, ChevronDown, CircleDashed, ListChecks, Loader2, Pencil, Plus, Undo2, X } from "lucide-react";
import { copilotApi, type Plan, type PlanStep, type Risk } from "@/lib/api/copilot-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LaunchChecklist } from "@/components/proactive/LaunchChecklist";
import { cn } from "@/lib/utils";

const RISK: Record<Risk, { label: string; cls: string }> = {
  low: { label: "Low risk", cls: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  medium: { label: "Medium risk", cls: "bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  high: { label: "High risk", cls: "bg-red-500/10 text-red-700 dark:text-red-300" },
};

const STATUS_TEXT: Record<Plan["status"], string> = {
  draft: "Waiting for your approval.",
  approved: "Approved, ready to run",
  running: "Running",
  done: "Done. Everything is a draft.",
  failed: "Stopped on a failed step",
  cancelled: "Cancelled",
};

function StepIcon({ status }: { status: PlanStep["status"] }) {
  if (status === "done") return <span className="flex size-5 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"><Check className="size-3" /></span>;
  if (status === "running") return <span className="flex size-5 items-center justify-center rounded-full bg-primary/10 text-primary"><Loader2 className="size-3 animate-spin" /></span>;
  if (status === "failed") return <span className="flex size-5 items-center justify-center rounded-full bg-red-500/15 text-red-700 dark:text-red-300"><X className="size-3" /></span>;
  if (status === "approved") return <span className="flex size-5 items-center justify-center rounded-full bg-primary/10 text-primary"><Check className="size-3" /></span>;
  return <span className="flex size-5 items-center justify-center rounded-full border text-muted-foreground"><CircleDashed className="size-3" /></span>;
}

/** The lines of a step worth seeing without opening it: audience, sender, source, and how each follow-up is written (with its goal). */
const KEY_DETAIL = /^(Audience|Senders?|Source|Follow-ups?( \d+)?|Schedule)$/;
const keyDetails = (details: { label: string; value: string }[]) => details.filter((d) => KEY_DETAIL.test(d.label)).slice(0, 5);

/** What the plan will create and what it will change, in one glance, before the steps. */
function Overview({ plan }: { plan: Plan }) {
  const creates = plan.steps.map((s) => s.preview.creates).filter((x): x is string => !!x);
  const changes = plan.steps.map((s) => s.preview.changes).filter((x): x is string => !!x);
  if (creates.length === 0 && changes.length === 0) return null;
  return (
    <div className="grid gap-3 border-t px-4 py-3 text-xs sm:grid-cols-2" data-testid="plan-overview">
      {creates.length > 0 && (
        <div>
          <p className="mb-1 font-medium">Will be created</p>
          <ul className="space-y-1">{creates.map((c, i) => <li key={`${c}-${i}`} className="flex items-start gap-1.5 text-muted-foreground"><Plus aria-hidden className="mt-0.5 size-3 shrink-0 text-emerald-600 dark:text-emerald-400" /><span className="min-w-0 [overflow-wrap:anywhere]">{c}</span></li>)}</ul>
        </div>
      )}
      {changes.length > 0 && (
        <div>
          <p className="mb-1 font-medium">Will be changed</p>
          <ul className="space-y-1">{changes.map((c, i) => <li key={`${c}-${i}`} className="flex items-start gap-1.5 text-muted-foreground"><Pencil aria-hidden className="mt-0.5 size-3 shrink-0 text-blue-600 dark:text-blue-400" /><span className="min-w-0 [overflow-wrap:anywhere]">{c}</span></li>)}</ul>
        </div>
      )}
    </div>
  );
}

function StepRow({ step, plan, acks, onAck, stepMode, busy, onApproveStep }: {
  step: PlanStep; plan: Plan; acks: Set<string>; onAck: (id: string, on: boolean) => void; stepMode: boolean; busy: boolean; onApproveStep: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const editable = (plan.status === "draft" || plan.status === "approved") && step.status === "pending";
  const p = step.preview;
  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <StepIcon status={step.status} />
        <div className="min-w-0 flex-1">
          <button type="button" className="flex w-full items-start gap-2 text-left" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium leading-snug">{step.position}. {step.title}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{p.creates ?? p.changes ?? step.kind.replace(/_/g, " ")}</span>
            </span>
            <span className={cn("shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium", RISK[step.risk].cls)}>{RISK[step.risk].label}</span>
            <ChevronDown className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
          </button>
          {!open && keyDetails(p.details).length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground" aria-label={`Key details of step ${step.position}`}>
              {keyDetails(p.details).map((d, i) => <li key={`${d.label}-${i}`} className="[overflow-wrap:anywhere]"><span className="font-medium text-foreground/80">{d.label}:</span> {d.value}</li>)}
            </ul>
          )}
          {step.status === "failed" && step.error && <p role="alert" className="mt-1.5 flex items-start gap-1.5 text-xs text-red-700 dark:text-red-300"><AlertTriangle className="mt-0.5 size-3 shrink-0" />{step.error}</p>}
          {step.status === "done" && step.open_url?.startsWith("/") && <Link to={step.open_url} className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">Open <ArrowRight className="size-3" /></Link>}
          {open && (
            <div className="mt-2 space-y-2 text-xs">
              {p.details.length > 0 && (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                  {p.details.map((d, i) => (
                    <div key={`${d.label}-${i}`} className="contents">
                      <dt className="text-muted-foreground">{d.label}</dt>
                      <dd className="min-w-0 break-words [overflow-wrap:anywhere]">{d.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {p.limits.length > 0 && (
                <div><p className="font-medium">Limits that apply</p><ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">{p.limits.map((l) => <li key={l}>{l}</li>)}</ul></div>
              )}
              {p.will_not.length > 0 && (
                <div><p className="font-medium">It will not</p><ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">{p.will_not.map((l) => <li key={l}>{l}</li>)}</ul></div>
              )}
            </div>
          )}
          {editable && step.needs_ack && (
            <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-md bg-amber-500/10 px-2.5 py-2 text-xs">
              <Checkbox className="mt-0.5" checked={acks.has(step.id) || step.acknowledged} disabled={busy} onCheckedChange={(v) => onAck(step.id, v === true)} aria-label={`I accept the import size and limits of step ${step.position}`} />
              <span>This sheet will pull leads from LinkedIn when you press Import later. I accept its size and the limits above.</span>
            </label>
          )}
          {editable && stepMode && (
            <Button size="sm" variant="outline" className="mt-2 h-7" disabled={busy || (step.needs_ack && !acks.has(step.id) && !step.acknowledged)} onClick={() => onApproveStep(step.id)}>
              Approve step {step.position}
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

export function PlanCard({ planId, initial, onEdit }: { planId: string; initial: Plan; onEdit?: (text: string) => void }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const key = ["copilot", workspaceId, "plan", planId] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () => copilotApi.plan(planId),
    initialData: initial,
    initialDataUpdatedAt: 0,
    refetchInterval: (query) => (query.state.data?.status === "running" ? 1000 : false),
    staleTime: 5_000,
  });
  const plan = q.data ?? initial;
  const [acks, setAcks] = useState<Set<string>>(new Set());
  const [stepMode, setStepMode] = useState(false);
  const put = (p: Plan) => qc.setQueryData(key, p);
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "That did not work");
  const refreshInbox = () => void qc.invalidateQueries({ queryKey: ["copilot", workspaceId, "approvals"] });

  const approveAll = useMutation({
    mutationFn: async () => { await copilotApi.approvePlan(planId, "all", [...acks]); return copilotApi.runPlan(planId); },
    onSuccess: (p) => { put(p); refreshInbox(); },
    onError: fail,
  });
  const approveStep = useMutation({ mutationFn: (stepId: string) => copilotApi.approvePlan(planId, [stepId], [...acks]), onSuccess: (p) => { put(p); refreshInbox(); }, onError: fail });
  const run = useMutation({ mutationFn: () => copilotApi.runPlan(planId), onSuccess: put, onError: fail });
  const cancel = useMutation({ mutationFn: () => copilotApi.cancelPlan(planId), onSuccess: (p) => { put(p); refreshInbox(); }, onError: fail });
  const retry = useMutation({ mutationFn: () => copilotApi.retryPlan(planId), onSuccess: put, onError: fail });
  const undo = useMutation({
    mutationFn: () => copilotApi.undoPlan(planId),
    onSuccess: (r) => {
      put(r.plan);
      void qc.invalidateQueries({ queryKey: ["copilot", workspaceId, "ai-created"] });
      if (r.refused.length) toast.warning(`Undid ${r.undone} step${r.undone === 1 ? "" : "s"}`, { description: r.refused.map((x) => `Step ${x.step}: ${x.reason}`).join(" ") });
      else toast.success("Plan undone", { description: `${r.undone} step${r.undone === 1 ? "" : "s"} taken back` });
    },
    onError: fail,
  });

  const busy = approveAll.isPending || approveStep.isPending || run.isPending || cancel.isPending || retry.isPending || undo.isPending;
  const onAck = (id: string, on: boolean) => setAcks((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const pendingSteps = plan.steps.filter((s) => s.status === "pending");
  const ackNeeded = pendingSteps.filter((s) => s.needs_ack && !s.acknowledged && !acks.has(s.id));
  const running = plan.status === "running";
  const hasApproved = plan.counts.approved > 0;
  const finished = plan.status === "done" || plan.status === "cancelled";
  const pct = plan.counts.total ? Math.round((plan.counts.done / plan.counts.total) * 100) : 0;

  return (
    <div className="overflow-hidden rounded-xl border bg-card" data-testid="plan-card">
      <div className="flex items-center gap-2 border-b px-4 py-2.5 text-xs font-medium text-muted-foreground">
        <ListChecks className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">Plan to review</span>
        <span className={cn("rounded-md px-1.5 py-0.5 text-[11px]", RISK[plan.risk].cls)}>{RISK[plan.risk].label}</span>
      </div>
      <div className="space-y-1 px-4 py-3">
        <p className="text-sm font-medium leading-snug">{plan.title}</p>
        {plan.summary && <p className="text-xs leading-relaxed text-muted-foreground">{plan.summary}</p>}
      </div>
      <Overview plan={plan} />
      <ul className="divide-y border-y" aria-label="Plan steps">
        {plan.steps.map((s) => <StepRow key={s.id} step={s} plan={plan} acks={acks} onAck={onAck} stepMode={stepMode} busy={busy} onApproveStep={(id) => approveStep.mutate(id)} />)}
      </ul>
      {(running || plan.counts.done > 0) && (
        <div className="px-4 pt-3" aria-live="polite">
          <div className="flex items-center justify-between text-xs text-muted-foreground"><span>{plan.counts.done} of {plan.counts.total} steps done</span><span>{pct}%</span></div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className={cn("h-full rounded-full transition-all", plan.status === "failed" ? "bg-red-500" : "bg-primary")} style={{ width: `${pct}%` }} /></div>
        </div>
      )}
      {plan.status === "failed" && plan.error && <p role="alert" className="px-4 pt-3 text-xs text-red-700 dark:text-red-300">{plan.error}</p>}
      {plan.status === "done" && !plan.undone && plan.steps.some((s) => s.kind === "create_campaign_draft" && s.status === "done") && <LaunchChecklist planId={planId} />}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p className="text-xs text-muted-foreground">{plan.undone ? "Undone" : STATUS_TEXT[plan.status]}{plan.status === "draft" && " Nothing has run."}</p>
        <div className="flex flex-wrap items-center gap-2">
          {(plan.status === "draft" || plan.status === "approved") && !running && (
            <>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => cancel.mutate()}>Cancel</Button>
              {onEdit && !hasApproved && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onEdit("Change the plan: ")}><Pencil /> Edit</Button>}
              {!hasApproved && <Button size="sm" variant="outline" disabled={busy} onClick={() => setStepMode((m) => !m)}>{stepMode ? "Approve all instead" : "Step by step"}</Button>}
              {hasApproved && <Button size="sm" disabled={busy} onClick={() => run.mutate()}>{run.isPending && <Loader2 className="animate-spin" />} Run approved steps</Button>}
              {!hasApproved && !stepMode && (
                <Button size="sm" disabled={busy || ackNeeded.length > 0} title={ackNeeded.length ? "Tick the LinkedIn import step first" : undefined} onClick={() => approveAll.mutate()}>
                  {approveAll.isPending && <Loader2 className="animate-spin" />} Approve and run
                </Button>
              )}
            </>
          )}
          {running && <Button size="sm" variant="outline" disabled={busy} onClick={() => cancel.mutate()}>Stop</Button>}
          {plan.status === "failed" && <Button size="sm" variant="outline" disabled={busy} onClick={() => retry.mutate()}>Fix and retry</Button>}
          {plan.can_undo && !plan.undone && <Button size="sm" variant="outline" disabled={busy} onClick={() => undo.mutate()}>{undo.isPending ? <Loader2 className="animate-spin" /> : <Undo2 />} Undo whole plan</Button>}
          {finished && plan.status === "done" && !plan.can_undo && !plan.undone && <span className="text-xs text-muted-foreground">Saved in the activity history</span>}
        </div>
      </div>
    </div>
  );
}
