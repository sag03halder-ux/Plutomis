"use client";

/**
 * The funnel builder: name, description, steps (a built-in stage and/or safe rules), the funnel's default scope, period and anchor,
 * private or shared, with a live preview of the counts that refreshes shortly after each edit. Saving creates the funnel or a new
 * version of it (the editor started from `funnel.version`; a stale save is answered with the current version and nothing is lost).
 * Steps move with buttons, so everything works from the keyboard. At 390 px the preview becomes a bar at the bottom.
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Download, Plus, Save } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useListOptions, usePipelines, useTags, useWorkspaceRole } from "@/hooks/useCrm";
import { ApiError } from "@/lib/api/http";
import { savedFunnelsApi, type FunnelDefinition, type SavedFunnel, type SavedFunnelResult, type SavedStage, type Visibility } from "@/lib/api/saved-funnels-api";
import { ANCHOR_LABELS, describeRate, viewerTimeZone } from "@/lib/funnel";
import {
  DEFAULT_SAVED_CONTROLS, MAX_STEPS, PERIOD_CHOICES, blankDefinition, definitionKey, draftIssues, emptyLookups, emptyStep, periodValue, periodFromValue, saveBlob, toSavedRequest, type Lookups,
} from "@/lib/saved-funnel";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { queryKeys } from "@/lib/query";
import { StepEditor, type StepStatus } from "./StepEditor";

export interface BuilderSeed { name: string; description: string; definition: FunnelDefinition }

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function useLookups(): Lookups {
  const options = useListOptions();
  const tags = useTags();
  const pipelines = usePipelines();
  return useMemo(() => {
    const l = emptyLookups();
    for (const c of options.data?.campaigns ?? []) l.campaigns.set(c.id, c.name);
    for (const s of options.data?.lists ?? []) l.lead_sheets.set(s.id, s.name);
    for (const t of tags.data ?? []) l.tags.set(t.id, t.name);
    for (const p of pipelines.data ?? []) for (const st of p.stages) l.deal_stages.set(st.id, `${p.name}: ${st.name}`);
    return l;
  }, [options.data, tags.data, pipelines.data]);
}

/** The live preview: leads at each step, as bars with the step rate. */
function Preview({ result, loading, error, issues, onRetry }: { result: SavedFunnelResult | undefined; loading: boolean; error: Error | null; issues: string[]; onRetry: () => void }) {
  if (issues.length > 0) {
    return (
      <div className="space-y-1.5 text-sm" data-testid="builder-issues">
        <p className="font-medium">Finish the funnel to see a preview</p>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">{issues.map((i) => <li key={i}>{i}</li>)}</ul>
      </div>
    );
  }
  if (error && !result) {
    return (
      <div className="space-y-2 text-sm" role="alert">
        <p className="flex items-start gap-2 text-destructive"><AlertCircle className="mt-0.5 size-4 shrink-0" /> Could not run the preview. This is not zero, we just do not know. {error.message}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
      </div>
    );
  }
  if (!result) {
    return <div className="space-y-3" aria-busy="true" aria-label="Loading the preview">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>;
  }
  const stages = result.stages.filter((s): s is SavedStage => s.tracked);
  const first = Math.max(...stages.map((s) => s.reached), 1);
  const leak = result.insights.find((i) => i.kind === "biggest_leak") as any;
  return (
    <div className={loading ? "space-y-3 opacity-60 transition-opacity" : "space-y-3"} aria-busy={loading} data-testid="builder-preview">
      <p className="text-xs text-muted-foreground">{result.meta.total_leads.toLocaleString()} lead{result.meta.total_leads === 1 ? "" : "s"} in the selection{result.meta.from ? `, ${ANCHOR_LABELS[result.meta.anchor as keyof typeof ANCHOR_LABELS].toLowerCase()} in the saved period` : ", all time"}</p>
      <ol className="space-y-2">
        {result.stages.map((s) => (
          <li key={s.key} className="space-y-1">
            {s.tracked ? (
              <>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate">{s.label}</span>
                  <span className="shrink-0 tabular-nums"><span className="font-semibold">{s.reached.toLocaleString()}</span>{s.step && s.index > 0 && <span className="ml-1.5 text-xs text-muted-foreground">{describeRate(s.step).percent ?? describeRate(s.step).counts}{s.step.directional && s.step.rate !== null ? "*" : ""}</span>}</span>
                </div>
                <div className="h-2 rounded bg-muted"><div className="h-2 rounded bg-primary" style={{ width: `${Math.max((s.reached / first) * 100, s.reached > 0 ? 1.5 : 0)}%` }} /></div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{s.label}: not tracked yet</p>
            )}
          </li>
        ))}
      </ol>
      {leak && <p className="rounded-md bg-amber-50 px-2.5 py-2 text-xs dark:bg-amber-500/10"><span className="font-medium">Biggest leak:</span> {leak.from_label} to {String(leak.to_label).toLowerCase()}, {leak.lost.toLocaleString()} of {leak.sample.toLocaleString()} did not get further{leak.directional ? " (directional)" : ""}.</p>}
      <p className="text-xs text-muted-foreground">* fewer than 20 leads, directional. Times between steps appear when you open the saved funnel.</p>
    </div>
  );
}

export function FunnelBuilder({ funnel, seed }: { funnel?: SavedFunnel; seed?: BuilderSeed }) {
  // the live preview stays in view beside the step editor
  useStickyRails();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const { isAdmin, canWrite } = useWorkspaceRole();
  const tz = useMemo(viewerTimeZone, []);
  const lookups = useLookups();

  const initial = useMemo<BuilderSeed>(
    () => (funnel ? { name: funnel.name, description: funnel.description ?? "", definition: funnel.definition } : seed ?? { name: "", description: "", definition: blankDefinition() }),
    [funnel, seed],
  );
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [def, setDef] = useState<FunnelDefinition>(initial.definition);
  const [visibility, setVisibility] = useState<Visibility>(funnel?.visibility ?? "private");
  const baseline = useMemo(() => JSON.stringify([initial.name, initial.description, definitionKey(initial.definition), funnel?.visibility ?? "private"]), [initial, funnel]);
  const dirty = JSON.stringify([name, description, definitionKey(def), visibility]) !== baseline;
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const issues = useMemo(() => draftIssues(name, def), [name, def]);
  // the preview ignores the name (it does not change any number) and waits for a pause in the editing
  const previewKey = useDebounced(issues.length === 0 ? definitionKey(def) : "", 600);
  const preview = useQuery<SavedFunnelResult>({
    queryKey: queryKeys.funnel.saved(workspaceId, { preview: previewKey }),
    queryFn: ({ signal }) => savedFunnelsApi.preview(JSON.parse(previewKey) as FunnelDefinition, { ...toSavedRequest(DEFAULT_SAVED_CONTROLS, def, tz), times: false, defaults: false }, signal),
    enabled: !!workspaceId && previewKey !== "",
    placeholderData: (prev) => prev,
    staleTime: 60_000,
    retry: false,
  });
  const statuses = useMemo(() => {
    const out = new Map<number, StepStatus>();
    for (const s of preview.data?.stages ?? []) out.set(s.index, s.tracked ? { tracked: true, reached: s.reached } : { tracked: false, reason: s.reason });
    return out;
  }, [preview.data]);

  const save = useMutation({
    mutationFn: async () => {
      const desc = description.trim() || null;
      if (funnel) return savedFunnelsApi.update(funnel.id, { version: funnel.version, name: name.trim(), description: desc, definition: def, ...(visibility !== funnel.visibility ? { visibility } : {}) });
      return savedFunnelsApi.create({ name: name.trim(), description: desc, definition: def, visibility });
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: queryKeys.funnel.all(workspaceId) });
      toast.success(funnel ? `Saved as version ${saved.version}` : "Funnel saved");
      navigate(`/funnels/${saved.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) toast.error("Someone else changed this funnel", { description: "Open it again to see their version. Your edits are still here until you leave." });
      else toast.error("Could not save the funnel", { description: (e as Error).message });
    },
  });

  const setStep = (i: number, s: FunnelDefinition["steps"][number]) => setDef((d) => ({ ...d, steps: d.steps.map((x, j) => (j === i ? s : x)) }));
  const move = (i: number, dir: -1 | 1) => setDef((d) => {
    const steps = [...d.steps];
    const j = i + dir;
    if (j < 0 || j >= steps.length) return d;
    [steps[i], steps[j]] = [steps[j]!, steps[i]!];
    return { ...d, steps };
  });
  const exportJson = async () => {
    const file = { format: "plutomis-funnel", version: 1, name: name.trim() || "Funnel", description: description.trim() || null, definition: def };
    saveBlob(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }), `${(name.trim() || "funnel").replace(/[^A-Za-z0-9_-]+/g, "-")}.json`);
  };
  const readOnly = !canWrite || (funnel ? !funnel.can_edit : false);
  const campaignOptions = [...lookups.campaigns.entries()];
  const sheetOptions = [...lookups.lead_sheets.entries()];
  const scopeValue = def.scope.campaign_id ? `campaign:${def.scope.campaign_id}` : def.scope.lead_sheet_id ? `sheet:${def.scope.lead_sheet_id}` : "all";
  const stages = (preview.data?.stages.filter((s) => s.tracked) ?? []) as SavedStage[];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-6 pb-24 lg:pb-0">
        {funnel && !funnel.can_edit && (
          <Alert><AlertTitle>You cannot edit this funnel</AlertTitle><AlertDescription>{funnel.visibility === "workspace" ? "Only a workspace owner or admin can edit a shared funnel." : "Only its owner can edit it."} Duplicate it to make your own copy.</AlertDescription></Alert>
        )}
        <section className="space-y-4 rounded-xl border bg-card p-4" aria-label="Name">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="funnel-name">Name</Label>
              <Input id="funnel-name" value={name} maxLength={80} disabled={readOnly} placeholder="For example: Reply to meeting" onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="funnel-description">Description (optional)</Label>
              <Textarea id="funnel-description" value={description} maxLength={500} rows={2} disabled={readOnly} className="min-h-9 resize-y" placeholder="What this funnel answers" onChange={(e) => setDescription(e.target.value)} />
            </div>
          </div>
        </section>

        <section className="space-y-3" aria-label="Steps">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Steps</h2>
              <p className="text-xs text-muted-foreground">A lead counts at a step when it passes that step and every step before it. Use a stage, rules, or both.</p>
            </div>
            <Button variant="outline" size="sm" disabled={readOnly || def.steps.length >= MAX_STEPS} onClick={() => setDef((d) => ({ ...d, steps: [...d.steps, emptyStep()] }))}>
              <Plus /> Add step
            </Button>
          </div>
          <ol className="space-y-3" data-testid="builder-steps">
            {def.steps.map((s, i) => (
              <fieldset key={i} disabled={readOnly} className="contents">
                <StepEditor
                  step={s} index={i} count={def.steps.length} previousHasStage={i > 0 && !!def.steps[i - 1]!.stage} lookups={lookups} status={statuses.get(i)}
                  onChange={(next) => setStep(i, next)} onMove={(dir) => move(i, dir)} onRemove={() => setDef((d) => ({ ...d, steps: d.steps.filter((_, j) => j !== i) }))}
                />
              </fieldset>
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">{def.steps.length} of {MAX_STEPS} steps. Steps that need the calendar, the bot or the CRM are kept and shown as not tracked until the workspace has them.</p>
        </section>

        <section className="space-y-4 rounded-xl border bg-card p-4" aria-label="Defaults">
          <div>
            <h2 className="text-base font-semibold">When the funnel opens</h2>
            <p className="text-xs text-muted-foreground">These are the starting choices. Whoever opens the funnel can change them without saving.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="funnel-scope">Which leads</Label>
              <Select value={scopeValue} disabled={readOnly} onValueChange={(v) => setDef((d) => ({ ...d, scope: v === "all" ? {} : v.startsWith("campaign:") ? { campaign_id: v.slice(9) } : { lead_sheet_id: v.slice(6) } }))}>
                <SelectTrigger id="funnel-scope" className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-80">
                  <SelectItem value="all">All leads</SelectItem>
                  {campaignOptions.length > 0 && <SelectGroup><SelectLabel>Campaigns</SelectLabel>{campaignOptions.map(([id, n]) => <SelectItem key={id} value={`campaign:${id}`}>{n}</SelectItem>)}</SelectGroup>}
                  {sheetOptions.length > 0 && <SelectGroup><SelectLabel>Lead sheets</SelectLabel>{sheetOptions.map(([id, n]) => <SelectItem key={id} value={`sheet:${id}`}>{n}</SelectItem>)}</SelectGroup>}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="funnel-period">Period</Label>
              <Select value={periodValue(def.period)} disabled={readOnly} onValueChange={(v) => setDef((d) => ({ ...d, period: periodFromValue(v) }))}>
                <SelectTrigger id="funnel-period" className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{PERIOD_CHOICES.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="funnel-anchor">Leads in the period are</Label>
              <Select value={def.anchor} disabled={readOnly || def.period.kind === "all"} onValueChange={(v) => setDef((d) => ({ ...d, anchor: v as FunnelDefinition["anchor"] }))}>
                <SelectTrigger id="funnel-anchor" className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(ANCHOR_LABELS) as Array<keyof typeof ANCHOR_LABELS>).map((a) => <SelectItem key={a} value={a}>{ANCHOR_LABELS[a]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <div className="flex items-center gap-3">
              <Switch id="funnel-share" checked={visibility === "workspace"} disabled={readOnly || !isAdmin} onCheckedChange={(v) => setVisibility(v ? "workspace" : "private")} />
              <div>
                <Label htmlFor="funnel-share" className="cursor-pointer">Share with the workspace</Label>
                <p className="text-xs text-muted-foreground">{isAdmin ? "Everyone in the workspace can open and run it. Only owners and admins can edit it." : "Only a workspace owner or admin can share a funnel. Export it as a file to hand it to one."}</p>
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={exportJson}><Download /> Export JSON</Button>
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => save.mutate()} disabled={readOnly || issues.length > 0 || save.isPending || (!!funnel && !dirty)}>
            <Save /> {save.isPending ? "Saving" : funnel ? "Save as a new version" : "Save funnel"}
          </Button>
          <Button variant="ghost" onClick={() => navigate(funnel ? `/funnels/${funnel.id}` : "/funnels?tab=mine")}>{dirty ? "Discard changes" : "Close"}</Button>
          {issues.length > 0 && <span className="text-xs text-muted-foreground">{issues.length} thing{issues.length === 1 ? "" : "s"} to finish</span>}
        </div>
      </div>

      <aside className="hidden lg:block" aria-label="Live preview">
        <div className="sticky top-4 max-h-[calc(100svh-2rem)] space-y-3 overflow-y-auto rounded-xl border bg-card p-4">
          <h2 className="text-base font-semibold">Live preview</h2>
          <Preview result={preview.data} loading={preview.isFetching} error={preview.error as Error | null} issues={issues} onRetry={() => preview.refetch()} />
        </div>
      </aside>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/95 px-4 py-2.5 backdrop-blur lg:hidden" data-testid="builder-preview-bar">
        <details>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="font-medium">Preview</span>
            <span className="min-w-0 truncate tabular-nums text-muted-foreground">
              {issues.length > 0 ? `${issues.length} to finish` : stages.length ? stages.map((s) => s.reached.toLocaleString()).join(" > ") : "Loading"}
            </span>
          </summary>
          <div className="mt-3 max-h-[55vh] overflow-y-auto pb-1">
            <Preview result={preview.data} loading={preview.isFetching} error={preview.error as Error | null} issues={issues} onRetry={() => preview.refetch()} />
          </div>
        </details>
      </div>
    </div>
  );
}
