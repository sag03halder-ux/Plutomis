"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { toast } from "sonner";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type Tag } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { useTags } from "@/hooks/useCrm";
import { cn } from "@/lib/utils";
import { colorOf } from "@/components/crm/TagChip";

interface TagPickerProps {
  /** Selected tag ids. */
  value: string[];
  onChange: (ids: string[]) => void;
  /** Allow typing a new tag name to create it. */
  allowCreate?: boolean;
  disabled?: boolean;
  children: ReactNode;
  align?: "start" | "end";
}

/** A popover with the workspace's tags: pick several, or create one by typing its name. */
export function TagPicker({ value, onChange, allowCreate = true, disabled, children, align = "start" }: TagPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { data: tags = [], isLoading } = useTags();

  const create = useMutation({
    mutationFn: (name: string) => crmApi.createTag({ name }),
    onSuccess: (tag: Tag) => {
      qc.invalidateQueries({ queryKey: queryKeys.crm.tags(workspaceId) });
      onChange([...value, tag.id]);
      setSearch("");
    },
    onError: (e: Error) => toast.error("Could not create the tag", { description: e.message }),
  });

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  const trimmed = search.trim();
  const exists = tags.some((t) => t.name.toLowerCase() === trimmed.toLowerCase());

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {children}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-64 p-0">
        <Command>
          <CommandInput placeholder="Find or create a tag" value={search} onValueChange={setSearch} />
          <CommandList>
            {isLoading ? (
              <div className="py-6 text-center text-sm text-muted-foreground">Loading tags...</div>
            ) : (
              <>
                <CommandEmpty>{allowCreate && trimmed ? "No tag with that name." : "No tags yet."}</CommandEmpty>
                <CommandGroup>
                  {tags.map((t) => (
                    <CommandItem key={t.id} value={t.name} onSelect={() => toggle(t.id)}>
                      <span className={cn("size-2 rounded-full", colorOf(t.color).dot)} />
                      <span className="min-w-0 flex-1 truncate">{t.name}</span>
                      <Check className={cn("size-4", value.includes(t.id) ? "opacity-100" : "opacity-0")} />
                    </CommandItem>
                  ))}
                </CommandGroup>
                {allowCreate && trimmed && !exists && (
                  <CommandGroup>
                    <CommandItem value={`create ${trimmed}`} onSelect={() => create.mutate(trimmed)} disabled={create.isPending}>
                      <Plus className="size-4" />
                      Create "{trimmed}"
                    </CommandItem>
                  </CommandGroup>
                )}
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
