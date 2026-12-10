"use client";

import { useState } from "react";
import { Filter, Search, Tag as TagIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MemberPicker } from "@/components/members/MemberPicker";
import { TagChip } from "@/components/crm/TagChip";
import { TagPicker } from "@/components/crm/TagPicker";
import { propertyValueText } from "@/components/crm/crm-format";
import { usePropertyDefinitions, useTags } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import type { CrmObjectType, ListFilters, PropertyDataType, PropertyDefinition, PropertyFilter } from "@/lib/api/crm-api";

/** Operators per property type: the same table the server enforces (api-server lib/crm-properties.ts). */
const OPS: Record<PropertyDataType, string[]> = {
  text: ["contains", "eq", "is_empty", "not_empty"],
  link: ["contains", "is_empty", "not_empty"],
  number: ["eq", "gt", "gte", "lt", "lte", "between", "is_empty", "not_empty"],
  date: ["on", "before", "after", "between", "is_empty", "not_empty"],
  boolean: ["is_true", "is_false", "is_empty"],
  select: ["is", "is_not", "any_of", "is_empty", "not_empty"],
  multi_select: ["has_any", "has_all", "is_empty", "not_empty"],
  user: ["is", "any_of", "is_empty", "not_empty"],
};

const OP_LABELS: Record<string, string> = {
  contains: "contains", eq: "is", is_empty: "is empty", not_empty: "is not empty", gt: "is more than", gte: "is at least", lt: "is less than", lte: "is at most",
  between: "is between", on: "is on", before: "is before", after: "is after", is_true: "is yes", is_false: "is no", is: "is", is_not: "is not", any_of: "is any of",
  has_any: "has any of", has_all: "has all of",
};
const NO_VALUE = new Set(["is_empty", "not_empty", "is_true", "is_false"]);

export const hasActiveFilters = (f: ListFilters) =>
  !!(f.q || f.owner || f.has_email !== undefined || (f.tag_ids && f.tag_ids.length) || (f.properties && f.properties.length));

function filterText(f: PropertyFilter, def: PropertyDefinition | undefined, memberName: (id: string) => string): string {
  const label = def?.label ?? "Property";
  const op = OP_LABELS[f.op] ?? f.op;
  if (NO_VALUE.has(f.op)) return `${label} ${op}`;
  const show = (v: unknown) => propertyValueText(def, v, memberName);
  const v = Array.isArray(f.value) ? (f.op === "between" ? f.value.join(" and ") : f.value.map(show).join(", ")) : show(f.value);
  return `${label} ${op} ${v}`;
}

interface Props {
  kind: Exclude<CrmObjectType, "deal">;
  filters: ListFilters;
  onChange: (next: ListFilters) => void;
}

export function FilterBar({ kind, filters, onChange }: Props) {
  const { data: members = [] } = useWorkspaceMembers();
  const { data: defs = [] } = usePropertyDefinitions(kind);
  const { data: tags = [] } = useTags();
  const memberName = (id: string) => members.find((m) => m.user_id === id)?.name ?? "Member";
  const set = (patch: Partial<ListFilters>) => onChange({ ...filters, ...patch });
  const selectedTags = tags.filter((t) => filters.tag_ids?.includes(t.id));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            value={filters.q ?? ""}
            onChange={(e) => set({ q: e.target.value || undefined })}
            placeholder={kind === "person" ? "Search name, headline, company or email" : "Search name or domain"}
            aria-label={kind === "person" ? "Search people" : "Search companies"}
            className="h-9 pl-8 text-sm"
          />
        </div>
        <Select value={filters.owner ?? "all"} onValueChange={(v) => set({ owner: v === "all" ? undefined : v })}>
          <SelectTrigger className="h-9 w-[170px] text-sm" aria-label="Filter by owner">
            <SelectValue placeholder="All owners" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All owners</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {members.map((m) => (
              <SelectItem key={m.user_id} value={m.user_id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <TagPicker value={filters.tag_ids ?? []} onChange={(ids) => set({ tag_ids: ids.length ? ids : undefined })} allowCreate={false}>
          <Button variant="outline" size="sm" className="h-9">
            <TagIcon /> Tags{selectedTags.length > 0 && <span className="tabular-nums text-muted-foreground">{selectedTags.length}</span>}
          </Button>
        </TagPicker>
        {defs.length > 0 && <AddPropertyFilter defs={defs} onAdd={(f) => set({ properties: [...(filters.properties ?? []), f] })} />}
        {hasActiveFilters(filters) && (
          <Button variant="ghost" size="sm" onClick={() => onChange({})}>
            Clear filters
          </Button>
        )}
      </div>

      {(selectedTags.length > 0 || (filters.properties?.length ?? 0) > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {selectedTags.length > 1 && (
            <Select value={filters.tag_mode ?? "any"} onValueChange={(v) => set({ tag_mode: v as "any" | "all" })}>
              <SelectTrigger className="h-7 w-[150px] text-xs" aria-label="Tag match">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Has any tag</SelectItem>
                <SelectItem value="all">Has all tags</SelectItem>
              </SelectContent>
            </Select>
          )}
          {selectedTags.map((t) => (
            <TagChip key={t.id} tag={t} onRemove={() => set({ tag_ids: filters.tag_ids!.filter((id) => id !== t.id) })} />
          ))}
          {(filters.properties ?? []).map((f, i) => (
            <span key={i} className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">
              {filterText(f, defs.find((d) => d.id === f.definition_id), memberName)}
              <button type="button" aria-label="Remove filter" onClick={() => set({ properties: filters.properties!.filter((_, j) => j !== i) })} className="-mr-1 rounded-full p-0.5 hover:bg-foreground/10">
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function AddPropertyFilter({ defs, onAdd }: { defs: PropertyDefinition[]; onAdd: (f: PropertyFilter) => void }) {
  const [open, setOpen] = useState(false);
  const [defId, setDefId] = useState<string>("");
  const [op, setOp] = useState<string>("");
  const [value, setValue] = useState<unknown>(undefined);
  const [value2, setValue2] = useState<string>("");
  const def = defs.find((d) => d.id === defId);

  const reset = () => {
    setDefId("");
    setOp("");
    setValue(undefined);
    setValue2("");
  };
  const ready = !!def && !!op && (NO_VALUE.has(op) || (op === "between" ? value !== undefined && value !== "" && value2 !== "" : value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0)));

  const submit = () => {
    if (!def || !ready) return;
    let v: unknown = value;
    if (NO_VALUE.has(op)) v = undefined;
    else if (def.data_type === "number") v = op === "between" ? [Number(value), Number(value2)] : Number(value);
    else if (op === "between") v = [value, value2];
    else if (["is", "is_not"].includes(op) && Array.isArray(v)) v = v[0];
    onAdd({ definition_id: def.id, op, ...(v !== undefined ? { value: v } : {}) });
    setOpen(false);
    reset();
  };

  const multiOptions = def && (def.data_type === "select" || def.data_type === "multi_select") && ["any_of", "has_any", "has_all"].includes(op);

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-9">
          <Filter /> Property filter
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Property</Label>
          <Select value={defId} onValueChange={(v) => { setDefId(v); setOp(""); setValue(undefined); }}>
            <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Choose a property" /></SelectTrigger>
            <SelectContent>
              {defs.map((d) => <SelectItem key={d.id} value={d.id}>{d.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {def && (
          <div className="space-y-1.5">
            <Label className="text-xs">Condition</Label>
            <Select value={op} onValueChange={(v) => { setOp(v); setValue(undefined); }}>
              <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Choose a condition" /></SelectTrigger>
              <SelectContent>
                {OPS[def.data_type].map((o) => <SelectItem key={o} value={o}>{OP_LABELS[o]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        {def && op && !NO_VALUE.has(op) && (
          <div className="space-y-1.5">
            <Label className="text-xs">Value</Label>
            {multiOptions ? (
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
                {def.options.map((o) => {
                  const list = Array.isArray(value) ? (value as string[]) : [];
                  return (
                    <label key={o.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={list.includes(o.id)} onChange={(e) => setValue(e.target.checked ? [...list, o.id] : list.filter((x) => x !== o.id))} />
                      {o.label}
                    </label>
                  );
                })}
              </div>
            ) : def.data_type === "select" || def.data_type === "multi_select" ? (
              <Select value={typeof value === "string" ? value : ""} onValueChange={setValue}>
                <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Choose an option" /></SelectTrigger>
                <SelectContent>{def.options.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            ) : def.data_type === "user" ? (
              <MemberPicker value={typeof value === "string" ? [value] : []} onChange={(ids) => setValue(ids[0])} className="h-8 text-sm" />
            ) : (
              <div className="flex items-center gap-2">
                <Input
                  className="h-8 text-sm"
                  type={def.data_type === "number" ? "number" : def.data_type === "date" ? "date" : "text"}
                  value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
                  onChange={(e) => setValue(e.target.value)}
                  aria-label="Filter value"
                />
                {op === "between" && (
                  <Input className="h-8 text-sm" type={def.data_type === "number" ? "number" : "date"} value={value2} onChange={(e) => setValue2(e.target.value)} aria-label="Filter upper value" />
                )}
              </div>
            )}
          </div>
        )}
        <Button size="sm" className="w-full" disabled={!ready} onClick={submit}>
          Add filter
        </Button>
      </PopoverContent>
    </Popover>
  );
}
