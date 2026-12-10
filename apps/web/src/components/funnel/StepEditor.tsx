"use client";

/**
 * One step of the funnel builder: a stage picker (the same stages the Outreach funnel counts, or "no stage" for a step made only of
 * rules), an optional name, the rules of the step in plain language, and move up, move down and remove buttons (keyboard friendly, no
 * drag needed). The live count of the step comes from the preview and is shown on the right.
 */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { FunnelStep } from "@/lib/api/saved-funnels-api";
import { MAX_RULES_PER_STEP, RULE_SPECS, STAGE_CHOICES, newRule, ruleSpec, stepName, type Lookups } from "@/lib/saved-funnel";
import { RuleEditor } from "./RuleEditor";

export interface StepStatus {
  tracked: boolean;
  reason?: string;
  reached?: number;
  of?: number;
}

const NO_STAGE = "__none";

export function StepEditor({ step, index, count, previousHasStage, lookups, status, onChange, onMove, onRemove }: {
  step: FunnelStep;
  index: number;
  count: number;
  previousHasStage: boolean;
  lookups: Lookups;
  status?: StepStatus;
  onChange: (s: FunnelStep) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}) {
  const timingAllowed = index > 0 && !!step.stage && previousHasStage;
  const groups = [...new Set(STAGE_CHOICES.map((s) => s.group))];
  const addRule = (type: string) => {
    const t = type as FunnelStep["rules"][number]["type"];
    onChange({ ...step, rules: [...step.rules, newRule(t)] });
  };
  const setRule = (i: number, r: FunnelStep["rules"][number]) => onChange({ ...step, rules: step.rules.map((x, j) => (j === i ? r : x)) });
  const titleId = `step-${index}-title`;
  return (
    <li className="rounded-xl border bg-card" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums" aria-hidden>{index + 1}</span>
        <h3 id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">{stepName(step, index)}</h3>
        {status && (
          status.tracked ? (
            status.reached !== undefined && <span className="text-sm tabular-nums" data-testid={`step-count-${index}`}><span className="font-semibold">{status.reached.toLocaleString()}</span> <span className="text-xs text-muted-foreground">leads</span></span>
          ) : <Badge variant="outline" className="font-normal">Not tracked yet</Badge>
        )}
        <div className="flex items-center">
          <Button variant="ghost" size="icon" className="size-8" disabled={index === 0} onClick={() => onMove(-1)} aria-label={`Move step ${index + 1} up`}><ArrowUp className="size-4" /></Button>
          <Button variant="ghost" size="icon" className="size-8" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={`Move step ${index + 1} down`}><ArrowDown className="size-4" /></Button>
          <Button variant="ghost" size="icon" className="size-8" disabled={count <= 2} onClick={onRemove} aria-label={`Remove step ${index + 1}`}><Trash2 className="size-4" /></Button>
        </div>
      </div>
      <div className="space-y-3 px-3 py-3">
        {status && !status.tracked && <p className="text-xs text-muted-foreground">{status.reason} This step is kept, left out of the counts and shown as not tracked, never as zero.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`step-${index}-stage`} className="text-xs">Stage</Label>
            <Select value={step.stage ?? NO_STAGE} onValueChange={(v) => onChange({ ...step, stage: v === NO_STAGE ? undefined : v })}>
              <SelectTrigger id={`step-${index}-stage`} className="h-9 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_STAGE}>No stage, only rules</SelectItem>
                {groups.map((g) => (
                  <SelectGroup key={g}>
                    <SelectLabel>{g}</SelectLabel>
                    {STAGE_CHOICES.filter((s) => s.group === g).map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`step-${index}-label`} className="text-xs">Name {step.stage ? "(optional)" : ""}</Label>
            <Input id={`step-${index}-label`} value={step.label ?? ""} maxLength={60} className="h-9" placeholder={step.stage ? stepName({ ...step, label: undefined }, index) : "For example: Interested leads"} onChange={(e) => onChange({ ...step, label: e.target.value || undefined })} />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">{step.rules.length === 0 ? "Rules (optional)" : step.stage ? "Only leads that match" : "Leads that match"}</p>
            {step.rules.length > 1 && (
              <ToggleGroup type="single" size="sm" variant="outline" value={step.match} onValueChange={(v) => v && onChange({ ...step, match: v as "all" | "any" })} aria-label="Match all rules or any rule">
                <ToggleGroupItem value="all" className="h-7 px-2.5 text-xs">All rules</ToggleGroupItem>
                <ToggleGroupItem value="any" className="h-7 px-2.5 text-xs">Any rule</ToggleGroupItem>
              </ToggleGroup>
            )}
          </div>
          {step.rules.length > 0 && (
            <ul className="space-y-2">
              {step.rules.map((r, i) => (
                <RuleEditor key={i} index={i} rule={r} lookups={lookups} timingAllowed={timingAllowed || r.type === "within_days_of_previous"} onChange={(next) => setRule(i, next)} onRemove={() => onChange({ ...step, rules: step.rules.filter((_, j) => j !== i) })} />
              ))}
            </ul>
          )}
          {step.rules.length < MAX_RULES_PER_STEP ? (
            <Select value="" onValueChange={addRule}>
              <SelectTrigger className="h-8 w-[170px] text-sm" aria-label={`Add a rule to step ${index + 1}`}><Plus className="mr-1 size-3.5" /><SelectValue placeholder="Add a rule" /></SelectTrigger>
              <SelectContent className="max-h-80">
                {RULE_SPECS.map((s) => <SelectItem key={s.type} value={s.type} disabled={s.type === "within_days_of_previous" && !timingAllowed}>{ruleSpec(s.type).label}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : <p className="text-xs text-muted-foreground">A step has at most {MAX_RULES_PER_STEP} rules.</p>}
        </div>
      </div>
    </li>
  );
}
