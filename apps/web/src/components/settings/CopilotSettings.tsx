"use client";

/**
 * Settings > Pluto: the assistant's name, the on/off switch (kill switch), the daily model call budget with a clear exhausted state, how much it may do
 * on its own per area (Ask first or Suggest) and whether what it creates is marked AI-created. Owners and admins change it; everyone else reads it.
 * The switch and the budget are enforced on the server, not here.
 */

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { SectionCard } from "@/components/ds";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { copilotApi, type CopilotMode } from "@/lib/api/copilot-api";
import { ProactiveSettings } from "./ProactiveSettings";
import { CreditsMeter } from "@/components/credits/CreditsMeter";
import { useEnforcedCredits } from "@/hooks/useAiCredits";

const NAME_OK = /^[\p{L}\p{N} _.'-]*$/u;
const MODE_TEXT: Record<CopilotMode, string> = {
  suggest: "Suggest: it makes drafts and edits what it created, with Undo. Anything you made yourself asks first.",
  ask: "Ask first: every change waits for your Confirm card.",
};

export default function CopilotSettings() {
  const { workspaceId } = useWorkspace();
  const credits = useEnforcedCredits(); // null unless AI credits are enforced: then the credits lead and the daily call budget is the safety limit
  const qc = useQueryClient();
  const key = ["copilot", workspaceId, "settings"] as const;
  const q = useQuery({ queryKey: key, enabled: !!workspaceId, queryFn: () => copilotApi.settings() });
  const view = q.data;
  const s = view?.settings;
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [budget, setBudget] = useState("300");
  const [modes, setModes] = useState<Record<string, CopilotMode>>({});
  const [marking, setMarking] = useState(true);
  const [efficient, setEfficient] = useState(false);

  useEffect(() => {
    if (!s) return;
    setName(s.name); setEnabled(s.enabled); setBudget(String(s.daily_call_budget)); setModes(s.modes); setMarking(s.ai_marking); setEfficient(!!s.efficient_mode);
  }, [s]);

  const limits = view?.limits;
  const nameProblem = !name.trim() ? "Give it a name" : name.length > (limits?.name_max ?? 24) ? `At most ${limits?.name_max ?? 24} characters` : !NAME_OK.test(name) ? "Letters, numbers, spaces and . _ ' - only" : null;
  const budgetNum = Number(budget);
  const budgetProblem = !limits ? null : !Number.isInteger(budgetNum) || budgetNum < limits.budget.min || budgetNum > limits.budget.max ? `A whole number from ${limits.budget.min} to ${limits.budget.max}` : null;
  const dirty = useMemo(() => !!s && (name.trim() !== s.name || enabled !== s.enabled || budgetNum !== s.daily_call_budget || marking !== s.ai_marking || efficient !== !!s.efficient_mode || JSON.stringify(modes) !== JSON.stringify(s.modes)), [s, name, enabled, budgetNum, marking, efficient, modes]);
  const canEdit = !!view?.can_edit;

  const save = useMutation({
    // efficient_mode is only sent when it changed, so saving the other settings never depends on it
    mutationFn: () => copilotApi.saveSettings({ name: name.trim(), enabled, daily_call_budget: budgetNum, modes, ai_marking: marking, ...(efficient !== !!s?.efficient_mode ? { efficient_mode: efficient } : {}), revision: s?.exists ? s.revision : undefined }),
    onSuccess: () => { toast.success("Pluto settings saved"); void qc.invalidateQueries({ queryKey: ["copilot", workspaceId] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });

  if (q.isError) return <Alert variant="destructive"><AlertTitle>Could not load Pluto settings</AlertTitle><AlertDescription>Try again in a moment.</AlertDescription></Alert>;
  if (q.isLoading || !view || !s) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="h-40 w-full" /><Skeleton className="h-56 w-full" /></div>;

  const used = view.usage.used;
  const pct = view.usage.budget > 0 ? Math.min(100, Math.round((used / view.usage.budget) * 100)) : 0;
  const resets = new Date(view.usage.resets_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="space-y-6" data-testid="copilot-settings">
      <div>
        <h2 className="text-2xl font-bold">Pluto</h2>
        <p className="mt-1 text-sm text-muted-foreground">One assistant for the whole app. It sets things up as drafts and looks after them. It never sends, starts, deletes or changes a limit.</p>
      </div>
      {!canEdit && <Alert><AlertTitle>Only owners and admins can change these settings</AlertTitle><AlertDescription>You can see how Pluto is set up for this workspace.</AlertDescription></Alert>}

      {credits && <CreditsMeter variant="block" />}

      <SectionCard title="Name and switch" description="The name shows in the header button, the panel title and the prompts.">
        <div className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="copilot-name">Name</Label>
            <Input id="copilot-name" value={name} maxLength={40} disabled={!canEdit} onChange={(e) => setName(e.target.value)} aria-invalid={!!nameProblem} aria-describedby="copilot-name-hint" className="max-w-xs" />
            <p id="copilot-name-hint" className={nameProblem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{nameProblem ?? `${name.length} of ${limits?.name_max ?? 24} characters. The button reads "Ask ${name.trim() || "Pluto"}".`}</p>
          </div>
          <div className="flex items-start justify-between gap-4 rounded-lg border px-4 py-3">
            <div>
              <Label htmlFor="copilot-on" className="text-sm font-medium">{name.trim() || "Pluto"} is {enabled ? "on" : "off"}</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">Turning it off stops every chat message and every plan step for the whole workspace at once. Things it already made stay as they are.</p>
            </div>
            <Switch id="copilot-on" checked={enabled} disabled={!canEdit} onCheckedChange={setEnabled} aria-label="Pluto on or off" />
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={credits ? "Daily safety limit" : "Daily model call budget"}
        description={credits
          ? "Your AI credits are what you can spend. On top of that, Pluto has a safety limit of model calls per day for the whole workspace. When it is reached Pluto pauses until 00:00 UTC, even if you still have credits. Every answer step is one model call."
          : "Every answer step Pluto takes is one model call. When the workspace has used its budget Pluto stops until 00:00 UTC."}
      >
        <div className="space-y-4">
          {view.usage.exhausted && (
            <Alert variant="destructive" data-testid="copilot-budget-exhausted">
              <AlertTriangle className="size-4" />
              <AlertTitle>{credits ? "Today's safety limit is reached" : "Today's budget is used up"}</AlertTitle>
              <AlertDescription>
                Pluto is paused until {resets} (00:00 UTC){credits && !credits.unlimited && credits.state !== "exhausted" ? ", even though you still have credits" : ""}. {canEdit ? (credits ? "Raise the limit below to continue today." : "Raise the budget below to continue today.") : (credits ? "An owner or admin can raise the limit." : "An owner or admin can raise the budget.")}
              </AlertDescription>
            </Alert>
          )}
          <div>
            <div className="flex items-center justify-between text-sm"><span>{used} of {view.usage.budget} {credits ? "model calls" : "calls"} used today</span><span className="text-muted-foreground">{pct}%</span></div>
            <Progress value={pct} className="mt-2 h-2" aria-label="Model calls used today" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="copilot-budget">Calls per day</Label>
            <Input id="copilot-budget" type="number" inputMode="numeric" min={limits?.budget.min} max={limits?.budget.max} value={budget} disabled={!canEdit} onChange={(e) => setBudget(e.target.value)} aria-invalid={!!budgetProblem} className="max-w-[10rem]" />
            <p className={budgetProblem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{budgetProblem ?? `From ${limits?.budget.min} to ${limits?.budget.max}. The default is ${limits?.budget.default}.`}</p>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="How much it does on its own" description="Per area, for Pluto's own edits. Starting a campaign, sending, deleting and connecting accounts are always yours.">
        <ul className="divide-y">
          {view.domains.map((d) => {
            const mode = (modes[d.key] ?? "suggest") as CopilotMode;
            return (
              <li key={d.key} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{d.label}</p>
                  <p className="text-xs text-muted-foreground">{MODE_TEXT[mode]}</p>
                </div>
                <Select value={mode} disabled={!canEdit} onValueChange={(v) => setModes((m) => ({ ...m, [d.key]: v as CopilotMode }))}>
                  <SelectTrigger className="w-36" aria-label={`${d.label} mode`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="suggest">Suggest</SelectItem>
                    <SelectItem value="ask">Ask first</SelectItem>
                  </SelectContent>
                </Select>
              </li>
            );
          })}
        </ul>
      </SectionCard>

      <SectionCard title="AI-created marking" description="Shows a small badge on campaigns, lead sheets, templates and docs Pluto made, and adds an AI-created filter to the campaigns list.">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="copilot-marking" className="text-sm">Mark what {name.trim() || "Pluto"} creates</Label>
          <Switch id="copilot-marking" checked={marking} disabled={!canEdit} onCheckedChange={setMarking} aria-label="Mark AI-created objects" />
        </div>
        {!marking && <p className="mt-2 text-xs text-muted-foreground">With marking off, new objects carry no badge, and Pluto asks before it edits anything, because it can no longer tell what it made.</p>}
      </SectionCard>

      <SectionCard title="Efficient mode" description="Pluto sends the AI less text with each step, which lowers the cost of every answer. Answers should stay the same.">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="copilot-efficient" className="text-sm font-medium">Efficient mode is {efficient ? "on" : "off"}</Label>
            <p className="mt-0.5 text-xs text-muted-foreground">For everyday requests like tasks, deals and messages, Pluto only gets the tools it needs, and long results from earlier in the chat are shortened. If it ever needs the full result again, it reads it again.</p>
          </div>
          <Switch id="copilot-efficient" checked={efficient} disabled={!canEdit || save.isPending} onCheckedChange={setEfficient} aria-label="Efficient mode on or off" />
        </div>
      </SectionCard>

      {canEdit && (
        <div className="flex items-center gap-3">
          <Button onClick={() => save.mutate()} disabled={!dirty || !!nameProblem || !!budgetProblem || save.isPending}>
            {save.isPending ? <Loader2 className="animate-spin" /> : dirty ? null : <Check />} {dirty ? "Save changes" : "Saved"}
          </Button>
          {dirty && <Button variant="ghost" onClick={() => { setName(s.name); setEnabled(s.enabled); setBudget(String(s.daily_call_budget)); setModes(s.modes); setMarking(s.ai_marking); setEfficient(!!s.efficient_mode); }}>Discard</Button>}
        </div>
      )}

      <hr className="my-2" />
      <ProactiveSettings />
    </div>
  );
}
