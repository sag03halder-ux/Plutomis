"use client";

/**
 * One rule of a custom funnel step, written as a sentence: [Lead status] [is | is not] [Replied, Messaged]. The set of rules is closed
 * (lib/saved-funnel.ts RULE_SPECS); nothing typed here is ever SQL, the server validates every value against its own whitelists.
 * Everything is keyboard reachable: native selects through shadcn Select, and a searchable checklist (Command) for multi-value rules.
 */
import { useState } from "react";
import { Check, ChevronsUpDown, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Rule, RuleType } from "@/lib/api/saved-funnels-api";
import { MAX_IDS, RULE_SPECS, ruleSpec, newRule, type Lookups } from "@/lib/saved-funnel";
import { cn } from "@/lib/utils";

type Option = { value: string; label: string };

/** A searchable multi-select: the chosen values show as removable badges, the list is a checklist. */
export function MultiPick({ label, options, value, onChange, max = 15, placeholder = "Choose" }: { label: string; options: Option[]; value: string[]; onChange: (v: string[]) => void; max?: number; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const names = new Map(options.map((o) => [o.value, o.label]));
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : value.length < max ? [...value, v] : value);
  return (
    <div className="flex min-w-0 basis-full flex-wrap items-center gap-1.5 sm:flex-1 sm:basis-0">
      {value.map((v) => (
        <Badge key={v} variant="secondary" className="gap-1 pr-1 font-normal">
          <span className="max-w-[12rem] truncate">{names.get(v) ?? "(removed)"}</span>
          <button type="button" className="rounded-sm p-0.5 hover:bg-background/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => toggle(v)} aria-label={`Remove ${names.get(v) ?? "value"}`}>
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 justify-between gap-2 font-normal" role="combobox" aria-expanded={open} aria-label={label}>
            {value.length === 0 ? placeholder : "Add or remove"} <ChevronsUpDown className="size-3.5 opacity-60" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search" aria-label={`Search ${label.toLowerCase()}`} />
            <CommandList>
              <CommandEmpty>Nothing found</CommandEmpty>
              <CommandGroup>
                {options.map((o) => (
                  <CommandItem key={o.value} value={o.label} onSelect={() => toggle(o.value)}>
                    <Check className={cn("mr-2 size-4", value.includes(o.value) ? "opacity-100" : "opacity-0")} />
                    <span className="truncate">{o.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
          {value.length >= max && <p className="border-t px-3 py-2 text-xs text-muted-foreground">At most {max} choices.</p>}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** Free text values (industries): type and press Enter to add. */
function TextList({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.trim().slice(0, 80);
    if (t && !value.includes(t) && value.length < 15) onChange([...value, t]);
    setDraft("");
  };
  return (
    <div className="flex min-w-0 basis-full flex-wrap items-center gap-1.5 sm:flex-1 sm:basis-0">
      {value.map((v) => (
        <Badge key={v} variant="secondary" className="gap-1 pr-1 font-normal">
          <span className="max-w-[12rem] truncate">{v}</span>
          <button type="button" className="rounded-sm p-0.5 hover:bg-background/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onChange(value.filter((x) => x !== v))} aria-label={`Remove ${v}`}><X className="size-3" /></button>
        </Badge>
      ))}
      <Input
        value={draft}
        maxLength={80}
        className="h-8 w-44"
        placeholder="Type and press Enter"
        aria-label="Industry text"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        onBlur={add}
      />
    </div>
  );
}

const SOURCE_NAME: Record<string, keyof Lookups> = { campaigns: "campaigns", lead_sheets: "lead_sheets", tags: "tags", deal_stages: "deal_stages" };

export function RuleEditor({ rule, onChange, onRemove, lookups, timingAllowed, index }: { rule: Rule; onChange: (r: Rule) => void; onRemove: () => void; lookups: Lookups; timingAllowed: boolean; index: number }) {
  const spec = ruleSpec(rule.type);
  const groups = [...new Set(RULE_SPECS.map((s) => s.group))];
  const setType = (t: string) => onChange({ ...newRule(t as RuleType), ...(rule.negate ? { negate: true } : {}) } as Rule);
  const idOptions: Option[] = spec.source ? [...lookups[SOURCE_NAME[spec.source]!]!.entries()].map(([value, label]) => ({ value, label })) : [];
  const patch = (p: Partial<Rule>) => onChange({ ...rule, ...p } as Rule);
  const isBool = rule.type === "replied" || rule.type === "email_present";
  return (
    <li className="relative flex flex-wrap items-start gap-2 rounded-lg border bg-background py-2 pl-2.5 pr-11" aria-label={`Rule ${index + 1}`}>
      <Select value={rule.type} onValueChange={setType}>
        <SelectTrigger className="h-8 w-[200px] text-sm" aria-label="Rule type"><SelectValue /></SelectTrigger>
        <SelectContent className="max-h-80">
          {groups.map((g) => (
            <SelectGroup key={g}>
              <SelectLabel>{g}</SelectLabel>
              {RULE_SPECS.filter((s) => s.group === g).map((s) => (
                <SelectItem key={s.type} value={s.type} disabled={s.type === "within_days_of_previous" && !timingAllowed}>{s.label}</SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {!isBool && (
        <Select value={rule.negate ? "not" : "is"} onValueChange={(v) => patch({ negate: v === "not" ? true : undefined })}>
          <SelectTrigger className="h-8 w-[110px] text-sm" aria-label="Is or is not"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="is">{rule.type === "industry" ? (rule.op === "contains" ? "contains" : "is one of") : "is"}</SelectItem>
            <SelectItem value="not">{rule.type === "industry" ? (rule.op === "contains" ? "does not contain" : "is none of") : "is not"}</SelectItem>
          </SelectContent>
        </Select>
      )}
      {spec.kind === "values" && "values" in rule && <MultiPick label={spec.label} options={spec.options ?? []} value={rule.values} onChange={(values) => patch({ values } as Partial<Rule>)} />}
      {spec.kind === "single" && rule.type === "connection_state" && (
        <Select value={rule.value} onValueChange={(value) => patch({ value } as Partial<Rule>)}>
          <SelectTrigger className="h-8 w-[240px] text-sm" aria-label="Connection"><SelectValue /></SelectTrigger>
          <SelectContent>{(spec.options ?? []).map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
      )}
      {isBool && "value" in rule && (
        <Select value={rule.value ? "yes" : "no"} onValueChange={(v) => patch({ value: v === "yes" } as Partial<Rule>)}>
          <SelectTrigger className="h-8 w-[110px] text-sm" aria-label={spec.label}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="yes">Yes</SelectItem><SelectItem value="no">No</SelectItem></SelectContent>
        </Select>
      )}
      {spec.kind === "ids" && "ids" in rule && <MultiPick label={spec.label} options={idOptions} value={rule.ids} max={MAX_IDS} onChange={(ids) => patch({ ids } as Partial<Rule>)} placeholder={idOptions.length ? "Choose" : "None to choose from"} />}
      {rule.type === "industry" && (
        <div className="flex basis-full flex-wrap items-center gap-2">
          <Select value={rule.op} onValueChange={(op) => patch({ op } as Partial<Rule>)}>
            <SelectTrigger className="h-8 w-[130px] text-sm" aria-label="How to match"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="contains">Contains text</SelectItem><SelectItem value="is_one_of">Exact name</SelectItem></SelectContent>
          </Select>
          <TextList value={rule.values} onChange={(values) => patch({ values } as Partial<Rule>)} />
        </div>
      )}
      {rule.type === "within_days_of_previous" && (
        <div className="flex items-center gap-2 text-sm">
          <Select value={rule.op} onValueChange={(op) => patch({ op } as Partial<Rule>)}>
            <SelectTrigger className="h-8 w-[200px] text-sm" aria-label="Within or after"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="within">within (at most)</SelectItem><SelectItem value="after">more than</SelectItem></SelectContent>
          </Select>
          <Input type="number" min={1} max={365} value={rule.days} className="h-8 w-20" aria-label="Days" onChange={(e) => patch({ days: Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))) } as Partial<Rule>)} />
          <span className="text-muted-foreground">days after the step before</span>
        </div>
      )}
      <Button variant="ghost" size="icon" className="absolute right-1.5 top-1.5 size-8 shrink-0" onClick={onRemove} aria-label={`Remove rule ${index + 1}`}><Trash2 className="size-4" /></Button>
    </li>
  );
}
