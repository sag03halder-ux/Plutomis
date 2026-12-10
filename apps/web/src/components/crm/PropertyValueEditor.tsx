"use client";

import { useEffect, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MemberPicker } from "@/components/members/MemberPicker";
import type { PropertyDefinition, PropertyValue } from "@/lib/api/crm-api";
import { cn } from "@/lib/utils";

interface Props {
  def: PropertyDefinition;
  value: PropertyValue | undefined;
  /** Called with the new value (null clears it). Text-like fields call it on blur or Enter, the rest on change. */
  onCommit: (value: PropertyValue) => void;
  disabled?: boolean;
  className?: string;
}

const CLEAR = "__clear__";

/** One editor per property type: text, number, date and link are inputs; select, multi select, boolean and user are pickers. */
export function PropertyValueEditor({ def, value, onCommit, disabled, className }: Props) {
  const [draft, setDraft] = useState<string>(value === null || value === undefined || Array.isArray(value) ? "" : String(value));
  useEffect(() => {
    setDraft(value === null || value === undefined || Array.isArray(value) ? "" : String(value));
  }, [value]);

  const commitText = () => {
    const current = value === null || value === undefined ? "" : String(value);
    if (draft === current) return;
    if (def.data_type === "number") {
      if (draft.trim() === "") return onCommit(null);
      const n = Number(draft);
      if (!Number.isFinite(n)) return setDraft(current);
      return onCommit(n);
    }
    onCommit(draft.trim() === "" ? null : draft.trim());
  };

  switch (def.data_type) {
    case "text":
    case "link":
    case "number":
      return (
        <Input
          value={draft}
          disabled={disabled}
          type={def.data_type === "number" ? "number" : def.data_type === "link" ? "url" : "text"}
          inputMode={def.data_type === "number" ? "decimal" : undefined}
          placeholder={def.data_type === "link" ? "https://" : "Empty"}
          aria-label={def.label}
          className={cn("h-8 text-sm", className)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      );
    case "date":
      return (
        <Input
          type="date"
          value={draft}
          disabled={disabled}
          aria-label={def.label}
          className={cn("h-8 text-sm", className)}
          onChange={(e) => {
            setDraft(e.target.value);
            onCommit(e.target.value || null);
          }}
        />
      );
    case "boolean":
      return (
        <label className="flex h-8 items-center gap-2 text-sm">
          <Checkbox checked={value === true} disabled={disabled} onCheckedChange={(c) => onCommit(c === true)} aria-label={def.label} />
          {value === true ? "Yes" : value === false ? "No" : "Not set"}
        </label>
      );
    case "select":
      return (
        <Select value={typeof value === "string" ? value : CLEAR} disabled={disabled} onValueChange={(v) => onCommit(v === CLEAR ? null : v)}>
          <SelectTrigger className={cn("h-8 text-sm", className)} aria-label={def.label}>
            <SelectValue placeholder="Empty" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CLEAR}>Empty</SelectItem>
            {def.options.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case "multi_select":
      return <MultiSelect def={def} value={Array.isArray(value) ? value : []} onCommit={onCommit} disabled={disabled} className={className} />;
    case "user":
      return (
        <MemberPicker
          value={typeof value === "string" ? [value] : []}
          onChange={(ids) => onCommit(ids[0] ?? null)}
          placeholder="Empty"
          disabled={disabled}
          className={cn("h-8 text-sm", className)}
        />
      );
  }
  return null;
}

function MultiSelect({ def, value, onCommit, disabled, className }: { def: PropertyDefinition; value: string[]; onCommit: (v: PropertyValue) => void; disabled?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const labels = value.map((id) => def.options.find((o) => o.id === id)?.label).filter(Boolean) as string[];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} aria-label={def.label} className={cn("h-8 w-full justify-between px-3 text-sm font-normal", labels.length === 0 && "text-muted-foreground", className)}>
          <span className="truncate">{labels.length ? labels.join(", ") : "Empty"}</span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-48 p-0">
        <Command>
          <CommandList>
            <CommandEmpty>No options.</CommandEmpty>
            <CommandGroup>
              {def.options.map((o) => {
                const on = value.includes(o.id);
                return (
                  <CommandItem key={o.id} value={o.label} onSelect={() => onCommit(on ? value.filter((v) => v !== o.id) : [...value, o.id])}>
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    <Check className={cn("size-4", on ? "opacity-100" : "opacity-0")} />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
