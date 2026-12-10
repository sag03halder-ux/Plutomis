"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList, CommandInput } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi } from "@/lib/api/crm-api";
import { cn } from "@/lib/utils";

interface Props {
  kind: "person" | "company";
  value: string | null;
  /** The label to show for the current value (the picker does not fetch it). */
  label: string | null;
  onChange: (id: string | null, label: string | null) => void;
  disabled?: boolean;
}

/** Search-as-you-type picker for one person or company. */
export function RecordPicker({ kind, value, label, onChange, disabled }: Props) {
  const { workspaceId } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const results = useQuery({
    queryKey: ["crm", workspaceId, "picker", kind, debounced],
    queryFn: async ({ signal }) => {
      const req = { filters: { q: debounced || undefined }, sort: { field: "name", dir: "asc" as const }, limit: 8 };
      if (kind === "person") return (await crmApi.listPeople(req, signal)).items.map((p) => ({ id: p.id, name: p.full_name, sub: p.company_name ?? p.headline ?? "" }));
      return (await crmApi.listCompanies(req, signal)).items.map((c) => ({ id: c.id, name: c.name, sub: c.domain ?? "" }));
    },
    enabled: open,
  });

  return (
    <div className="flex items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" role="combobox" aria-expanded={open} disabled={disabled} className={cn("h-9 flex-1 justify-between font-normal", !value && "text-muted-foreground")}>
            <span className="truncate">{value ? (label ?? "Selected") : kind === "person" ? "Choose a person" : "Choose a company"}</span>
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0">
          <Command shouldFilter={false}>
            <CommandInput placeholder={kind === "person" ? "Search people" : "Search companies"} value={search} onValueChange={setSearch} />
            <CommandList>
              {results.isLoading ? (
                <div className="py-6 text-center text-sm text-muted-foreground">Searching...</div>
              ) : (
                <>
                  <CommandEmpty>Nothing found.</CommandEmpty>
                  <CommandGroup>
                    {results.data?.map((r) => (
                      <CommandItem key={r.id} value={r.id} onSelect={() => { onChange(r.id, r.name); setOpen(false); }}>
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm">{r.name}</span>{r.sub && <span className="block truncate text-xs text-muted-foreground">{r.sub}</span>}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && !disabled && (
        <Button type="button" variant="ghost" size="icon" className="size-9" aria-label="Clear" onClick={() => onChange(null, null)}>
          <X />
        </Button>
      )}
    </div>
  );
}
