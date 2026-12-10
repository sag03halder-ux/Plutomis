"use client";

import { useState } from "react";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { cn } from "@/lib/utils";

interface MemberPickerProps {
  /** Selected user ids. */
  value: string[];
  onChange: (userIds: string[]) => void;
  /** Allow more than one member (assignees). Default is a single choice. */
  multiple?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

/** Pick workspace members, for example a task's assignees. */
export function MemberPicker({
  value,
  onChange,
  multiple = false,
  placeholder = "Select a member",
  disabled,
  className,
}: MemberPickerProps) {
  const [open, setOpen] = useState(false);
  const { data: members = [], isLoading, isError } = useWorkspaceMembers();
  const selected = members.filter((m) => value.includes(m.user_id));

  const toggle = (userId: string) => {
    if (multiple) {
      onChange(value.includes(userId) ? value.filter((id) => id !== userId) : [...value, userId]);
    } else {
      onChange(value.includes(userId) ? [] : [userId]);
      setOpen(false);
    }
  };

  const label =
    selected.length === 0
      ? placeholder
      : selected.length === 1
        ? selected[0]!.name
        : `${selected.length} members`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn("w-full justify-between font-normal", selected.length === 0 && "text-muted-foreground", className)}
        >
          <span className="flex min-w-0 items-center gap-2">
            {selected.length === 1 && <MemberAvatar member={selected[0]!} className="size-5" />}
            <span className="truncate">{label}</span>
          </span>
          <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-56 p-0">
        <Command>
          <CommandInput placeholder="Search members..." />
          <CommandList>
            {isLoading ? (
              <div className="py-6 text-center text-sm text-muted-foreground">Loading members...</div>
            ) : isError ? (
              <div className="py-6 text-center text-sm text-muted-foreground">Could not load members.</div>
            ) : (
              <>
                <CommandEmpty>{members.length === 0 ? "No members yet." : "No members found."}</CommandEmpty>
                <CommandGroup>
                  {members.map((m) => (
                    <CommandItem key={m.user_id} value={`${m.name} ${m.user_id}`} onSelect={() => toggle(m.user_id)}>
                      <MemberAvatar member={m} />
                      <span className="min-w-0 flex-1 truncate">{m.name}</span>
                      <span className="text-xs capitalize text-muted-foreground">{m.role}</span>
                      <CheckIcon className={cn("size-4", value.includes(m.user_id) ? "opacity-100" : "opacity-0")} />
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
