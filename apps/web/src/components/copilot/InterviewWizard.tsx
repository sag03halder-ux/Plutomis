"use client";

/**
 * "Set me up": a guided interview that asks about the company, the audience, how it sells, red lines and tone, the person's voice and their meeting preferences,
 * then makes PROPOSALS only (a draft SOP, profile fields to review, a starter plan, a Brain check). Every answer is plain text the person wrote, saved as they go,
 * so they can leave and resume. Each step can be skipped. Before anything is proposed they see all their answers. Nothing is applied.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Loader2, Pencil, SkipForward, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Field } from "@/components/setup-kit";
import { EmptyState } from "@/components/ds";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useInterviewQuery } from "@/hooks/useProactive";
import { proactiveApi, type Interview, type InterviewQuestion, type InterviewStepKey, type InterviewStepSpec } from "@/lib/api/proactive-api";
import { cn } from "@/lib/utils";

type Draft = Record<string, string>;

function QuestionField({ q, value, onChange, onBlur, error, disabled }: { q: InterviewQuestion; value: string; onChange: (v: string) => void; onBlur: () => void; error?: string | null; disabled: boolean }) {
  const id = `iv-${q.key}`;
  const label = q.required ? `${q.label} (needed)` : q.label;
  return (
    <Field id={id} label={label} hint={q.hint} error={error}>
      {q.kind === "select" ? (
        <Select value={value || undefined} disabled={disabled} onValueChange={(v) => { onChange(v); }}>
          <SelectTrigger id={id} className="w-full max-w-xs"><SelectValue placeholder="Choose one" /></SelectTrigger>
          <SelectContent>{(q.options ?? []).map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
      ) : q.kind === "short" ? (
        <Input id={id} value={value} maxLength={q.max} disabled={disabled} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} aria-invalid={!!error} />
      ) : (
        <Textarea id={id} value={value} maxLength={q.max} rows={q.kind === "list" ? 3 : 4} disabled={disabled} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} aria-invalid={!!error} className="resize-y" />
      )}
      {(q.kind === "long" || q.kind === "list") && <p className="text-right text-[11px] tabular-nums text-muted-foreground">{value.length} of {q.max}</p>}
    </Field>
  );
}

function Progress({ steps, current, skipped, done, onGo }: { steps: InterviewStepSpec[]; current: number; skipped: string[]; done: Set<string>; onGo: (i: number) => void }) {
  return (
    <>
      <p className="text-xs text-muted-foreground sm:hidden" aria-live="polite">Step {Math.min(current + 1, steps.length)} of {steps.length}: {steps[Math.min(current, steps.length - 1)]?.title}</p>
      <ol className="flex gap-1.5" aria-label="Interview steps">
        {steps.map((s, i) => {
          const state = i === current ? "current" : skipped.includes(s.key) ? "skipped" : done.has(s.key) ? "done" : "open";
          return (
            <li key={s.key} className="min-w-0 flex-1">
              <button type="button" onClick={() => onGo(i)} aria-current={state === "current" ? "step" : undefined} className="block w-full text-left">
                <span className={cn("block h-1.5 rounded-full", state === "current" ? "bg-primary" : state === "done" ? "bg-success" : state === "skipped" ? "bg-muted-foreground/40" : "bg-muted")} />
                <span className={cn("mt-1.5 hidden truncate text-[11px] sm:block", state === "current" ? "font-medium text-foreground" : "text-muted-foreground")}>
                  {s.title}{state === "skipped" ? " (skipped)" : ""}
                  <span className="sr-only">{state === "done" ? " (answered)" : state === "current" ? " (current step)" : ""}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function ProposalRow({ title, children, href, label }: { title: string; children: React.ReactNode; href?: string; label?: string }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-[1_1_14rem]"><p className="text-sm font-medium">{title}</p><p className="text-sm text-muted-foreground">{children}</p></div>
      {href && <Button asChild size="sm" variant="outline"><Link to={href}>{label ?? "Review"} <ArrowRight aria-hidden /></Link></Button>}
    </li>
  );
}

function Finished({ iv, onAgain, onDelete, deleting }: { iv: Interview; onAgain: () => void; onDelete: () => void; deleting: boolean }) {
  const p = iv.proposals;
  const skipped = (v: unknown): v is { skipped: string } => !!v && typeof v === "object" && "skipped" in (v as object);
  return (
    <div className="space-y-4" data-testid="interview-finished">
      <div className="flex items-start gap-3 rounded-lg border bg-muted/40 px-4 py-3">
        <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0 text-success" />
        <div><p className="text-sm font-medium">Proposals are ready for your review</p><p className="text-sm text-muted-foreground">Nothing was applied. Each proposal below cites your own answers, and you decide what happens to it.</p></div>
      </div>
      <ul className="divide-y rounded-lg border px-4 py-3" aria-label="Proposals">
        {p?.sop_doc && <ProposalRow title="A draft SOP" href={p.sop_doc.href} label="Open the doc">Written from your answers, word for word. Only Pluto can read it until you choose more in the doc's AI use panel.</ProposalRow>}
        {p?.profile_fill && (skipped(p.profile_fill) ? <ProposalRow title="Business Profile fields">{p.profile_fill.skipped}</ProposalRow> : <ProposalRow title={`${p.profile_fill.fields} Business Profile fields`} href={p.profile_fill.href}>Company, audience, how you sell and red lines. Accept, edit or dismiss each one.</ProposalRow>)}
        {p?.plan && (skipped(p.plan) ? <ProposalRow title="A starter campaign plan">{p.plan.skipped}</ProposalRow> : <ProposalRow title="A starter campaign plan" href={p.plan.href} label="Open the plan">{p.plan.steps} steps that make drafts only: a lead sheet, a campaign, the reply bot draft and a funnel. The wording is a first draft from your answers. You press Start.</ProposalRow>)}
        {p?.brain_check && (skipped(p.brain_check) ? <ProposalRow title="Brain check">{p.brain_check.skipped}</ProposalRow> : <ProposalRow title="Brain check" href={p.brain_check.href} label="See findings">{p.brain_check.open_findings} open finding{p.brain_check.open_findings === 1 ? "" : "s"}{p.brain_check.score !== null ? `, SOP health ${p.brain_check.score}` : ""}.</ProposalRow>)}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={onAgain}>Start a new interview</Button>
        <Button variant="ghost" onClick={onDelete} disabled={deleting}>{deleting ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete my interview answers</Button>
      </div>
      <p className="text-xs text-muted-foreground">Deleting the answers does not remove the doc or the proposals: they are yours now.</p>
    </div>
  );
}

export function InterviewWizard({ onClose }: { onClose?: () => void }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const q = useInterviewQuery();
  const steps = q.data?.steps ?? [];
  const iv = q.data?.interview ?? null;
  const key = ["copilot", workspaceId, "interview"] as const;
  const put = (i: Interview | null) => qc.setQueryData(key, (old: any) => ({ ...(old ?? {}), interview: i }));
  const [draft, setDraft] = useState<Record<string, Draft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [view, setView] = useState<"ask" | "review">("ask");
  const loadedId = useRef<string | null>(null);
  const saved = useRef<Record<string, string>>({});

  // the answers come from the server once per interview; after that the screen holds what the person is typing
  useEffect(() => {
    if (!iv || loadedId.current === iv.id) return;
    loadedId.current = iv.id;
    const d: Record<string, Draft> = {};
    const flat: Record<string, string> = {};
    for (const [s, a] of Object.entries(iv.answers)) { d[s] = { ...(a as Draft) }; for (const [k, v] of Object.entries(a as Draft)) flat[`${s}.${k}`] = v; }
    setDraft(d);
    saved.current = flat;
    setView(iv.status === "review" ? "review" : "ask");
  }, [iv]);

  const start = useMutation({ mutationFn: () => proactiveApi.startInterview(), onSuccess: (r) => { loadedId.current = null; put(r.interview); }, onError: (e) => toast.error(e instanceof Error ? e.message : "Could not start") });
  const skip = useMutation({ mutationFn: (v: { step: string; skip: boolean }) => proactiveApi.skipInterviewStep(iv!.id, v.step, v.skip), onSuccess: put });
  const goStep = useMutation({ mutationFn: (step: string) => proactiveApi.setInterviewStep(iv!.id, step), onSuccess: put });
  const review = useMutation({ mutationFn: () => proactiveApi.reviewInterview(iv!.id), onSuccess: (i) => { put(i); setView("review"); }, onError: (e) => toast.error(e instanceof Error ? e.message : "Could not review") });
  const finish = useMutation({
    mutationFn: () => proactiveApi.finishInterview(iv!.id),
    onSuccess: (i) => { put(i); void qc.invalidateQueries({ queryKey: ["copilot", workspaceId] }); void qc.invalidateQueries({ queryKey: ["brain-check"] }); toast.success("Proposals are ready for your review"); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not make the proposals"),
  });
  const wipe = useMutation({ mutationFn: () => proactiveApi.deleteAllInterviews(), onSuccess: () => { loadedId.current = null; put(null); setDraft({}); toast.success("Your interview answers are deleted"); }, onError: (e) => toast.error(e instanceof Error ? e.message : "Could not delete") });

  const stepIndex = Math.max(0, steps.findIndex((s) => s.key === iv?.step));
  const spec = steps[stepIndex];
  const answered = useMemo(() => new Set(steps.filter((s) => s.questions.some((qq) => (draft[s.key]?.[qq.key] ?? "").trim())).map((s) => s.key)), [steps, draft]);

  /** Saves every changed answer of a step, one by one. Returns false when the server refused one (and says why under the field). */
  const saveStep = async (s: InterviewStepSpec): Promise<boolean> => {
    if (!iv) return false;
    let ok = true;
    const nextErr = { ...errors };
    for (const qq of s.questions) {
      const v = (draft[s.key]?.[qq.key] ?? "").trim();
      const flat = `${s.key}.${qq.key}`;
      if ((saved.current[flat] ?? "") === v) continue;
      try {
        const out = await proactiveApi.saveAnswer(iv.id, s.key, qq.key, v);
        saved.current[flat] = v;
        delete nextErr[flat];
        put(out);
      } catch (e) {
        ok = false;
        nextErr[flat] = e instanceof Error ? e.message : "Could not save";
      }
    }
    setErrors(nextErr);
    return ok;
  };
  const set = (s: string, k: string, v: string) => setDraft((d) => ({ ...d, [s]: { ...(d[s] ?? {}), [k]: v } }));
  const move = async (to: number) => {
    if (!spec) return;
    if (!(await saveStep(spec))) return;
    const target = steps[to];
    if (target) goStep.mutate(target.key);
  };
  const next = async () => {
    if (!spec) return;
    if (!(await saveStep(spec))) return;
    if (stepIndex < steps.length - 1) goStep.mutate(steps[stepIndex + 1]!.key);
    else review.mutate();
  };

  if (q.isPending) return <div aria-busy="true" className="space-y-3 p-4"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-2 w-full" /><Skeleton className="h-32 w-full" /></div>;
  if (q.isError) return <div className="p-4"><EmptyState variant="error" title="Could not load the interview" description="Your answers are safe: this is the load that failed." action={{ label: "Retry", onClick: () => q.refetch() }} /></div>;

  if (!iv) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-10 text-center" data-testid="interview-intro">
        <span className="flex size-11 items-center justify-center rounded-full bg-primary/10 text-primary"><Sparkles className="size-5" /></span>
        <h2 className="text-lg font-semibold tracking-tight">Set me up</h2>
        <p className="max-w-md text-sm text-muted-foreground">Six short steps about your company, your audience and how you sell. You write the answers in your own words, skip what you want and come back later. At the end you get proposals to review: nothing is applied for you.</p>
        <Button onClick={() => start.mutate()} disabled={start.isPending}>{start.isPending && <Loader2 className="animate-spin" />} Start the interview</Button>
        {onClose && <Button variant="ghost" size="sm" onClick={onClose}>Not now</Button>}
      </div>
    );
  }

  if (iv.status === "finished") return <div className="p-4"><Finished iv={iv} deleting={wipe.isPending} onDelete={() => wipe.mutate()} onAgain={() => start.mutate()} /></div>;

  const missing = iv.missing_required;
  const busy = goStep.isPending || review.isPending || skip.isPending;

  if (view === "review") {
    return (
      <div className="space-y-4 p-4" data-testid="interview-review">
        <div><h2 className="text-base font-semibold">Review your answers</h2><p className="text-sm text-muted-foreground">This is everything Pluto will use. It will write a draft SOP from it and propose profile fields, a starter plan and a Brain check. Nothing is applied.</p></div>
        {missing.length > 0 && <p role="alert" className="flex items-start gap-2 rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-fg"><AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />Still needed: {missing.map((m) => m.label).join("; ")}.</p>}
        <div className="space-y-3">
          {steps.map((s, i) => {
            const skippedStep = iv.skipped.includes(s.key);
            const rows = s.questions.map((qq) => ({ qq, v: (draft[s.key]?.[qq.key] ?? iv.answers[s.key]?.[qq.key] ?? "").trim() })).filter((r) => r.v);
            return (
              <section key={s.key} className="rounded-lg border">
                <div className="flex items-center justify-between gap-2 border-b px-4 py-2.5"><h3 className="text-sm font-medium">{s.title}{skippedStep && <span className="ml-2 text-xs font-normal text-muted-foreground">Skipped</span>}</h3><Button size="sm" variant="ghost" className="h-7" onClick={() => { setView("ask"); void goStep.mutateAsync(s.key); }} aria-label={`Edit ${s.title}`}><Pencil /> Edit</Button></div>
                {rows.length > 0 ? (
                  <dl className="space-y-2 px-4 py-3 text-sm">{rows.map(({ qq, v }) => <div key={qq.key}><dt className="text-xs text-muted-foreground">{qq.label}</dt><dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{v}</dd></div>)}</dl>
                ) : <p className="px-4 py-3 text-sm text-muted-foreground">{skippedStep ? "You skipped this step." : "No answers in this step."}</p>}
                <span className="sr-only">Step {i + 1}</span>
              </section>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setView("ask")}><ArrowLeft /> Back to the questions</Button>
          <Button onClick={() => finish.mutate()} disabled={finish.isPending || missing.length > 0}>{finish.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />} Make the proposals</Button>
        </div>
      </div>
    );
  }

  const isSkipped = !!spec && iv.skipped.includes(spec.key);
  return (
    <div className="space-y-5 p-4" data-testid="interview">
      <div className="space-y-2.5"><Progress steps={steps} current={stepIndex} skipped={iv.skipped} done={answered} onGo={(i) => void move(i)} /></div>
      {spec && (
        <div className="space-y-4">
          <div><h2 className="text-base font-semibold">{spec.title}</h2><p className="text-sm text-muted-foreground">{spec.intro}</p></div>
          {isSkipped ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed px-4 py-4">
              <p className="text-sm text-muted-foreground">You skipped this step. Nothing is proposed from it.</p>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => skip.mutate({ step: spec.key, skip: false })}>Answer it after all</Button>
            </div>
          ) : (
            <div className="space-y-4">
              {spec.questions.map((qq) => (
                <QuestionField
                  key={qq.key} q={qq} value={draft[spec.key]?.[qq.key] ?? iv.answers[spec.key]?.[qq.key] ?? ""} disabled={busy} error={errors[`${spec.key}.${qq.key}`]}
                  onChange={(v) => { set(spec.key, qq.key, v); if (qq.kind === "select") setTimeout(() => void saveSelect(spec, qq, v), 0); }}
                  onBlur={() => void saveStep(spec)}
                />
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
            <div className="flex items-center gap-2">
              <Button variant="outline" disabled={busy || stepIndex === 0} onClick={() => void move(stepIndex - 1)}><ArrowLeft /> Back</Button>
              {!isSkipped && <Button variant="ghost" disabled={busy} onClick={() => skip.mutate({ step: spec.key, skip: true }, { onSuccess: () => { if (stepIndex < steps.length - 1) goStep.mutate(steps[stepIndex + 1]!.key); } })}><SkipForward /> Skip this step</Button>}
            </div>
            <Button disabled={busy} onClick={() => void next()}>{busy && <Loader2 className="animate-spin" />}{stepIndex === steps.length - 1 ? "Review my answers" : "Next"}{!busy && (stepIndex === steps.length - 1 ? <Check /> : <ArrowRight />)}</Button>
          </div>
          <p className="text-xs text-muted-foreground">Saved as you go. Plain text only: leave passwords, keys and tokens out. <button type="button" className="underline underline-offset-2" onClick={() => wipe.mutate()}>Delete my interview answers</button></p>
        </div>
      )}
    </div>
  );

  async function saveSelect(s: InterviewStepSpec, qq: InterviewQuestion, v: string) {
    if (!iv) return;
    try {
      put(await proactiveApi.saveAnswer(iv.id, s.key, qq.key, v));
      saved.current[`${s.key}.${qq.key}`] = v;
    } catch (e) {
      setErrors((x) => ({ ...x, [`${s.key}.${qq.key}`]: e instanceof Error ? e.message : "Could not save" }));
    }
  }
}

export type { InterviewStepKey };
