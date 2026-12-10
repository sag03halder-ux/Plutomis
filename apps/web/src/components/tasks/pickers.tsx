"use client";

import { useState, type ReactNode } from "react";
import { CheckIcon, PlusIcon, UserRoundXIcon, XIcon } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { PriorityIcon, StatusIcon } from "@/components/tasks/icons";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useCreateProject, useTaskProjects } from "@/hooks/useTasks";
import type { ProjectRef, TaskPriority, TaskStatus } from "@/lib/api/tasks-api";
import { TASK_PRIORITIES, TASK_STATUSES } from "@/lib/tasks";
import { cn } from "@/lib/utils";

const Tick = ({ on }: { on: boolean }) => <CheckIcon className={cn("ml-auto size-4", on ? "opacity-100" : "opacity-0")} />;

export function StatusOptions({ value, onPick }: { value?: TaskStatus | null; onPick: (s: TaskStatus) => void }) {
  return (
    <Command>
      <CommandInput placeholder="Set status..." />
      <CommandList>
        <CommandEmpty>No status found.</CommandEmpty>
        <CommandGroup>
          {TASK_STATUSES.map((s) => (
            <CommandItem key={s.value} value={s.label} onSelect={() => onPick(s.value)}>
              <StatusIcon status={s.value} />
              {s.label}
              <Tick on={value === s.value} />
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

export function PriorityOptions({ value, onPick }: { value?: TaskPriority | null; onPick: (p: TaskPriority) => void }) {
  return (
    <Command>
      <CommandInput placeholder="Set priority..." />
      <CommandList>
        <CommandEmpty>No priority found.</CommandEmpty>
        <CommandGroup>
          {TASK_PRIORITIES.map((p) => (
            <CommandItem key={p.value} value={p.label} onSelect={() => onPick(p.value)}>
              <PriorityIcon priority={p.value} />
              {p.label}
              <Tick on={value === p.value} />
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/** Members plus "Unassigned". With `allowAny`, also "Me" and "Anyone" for filters. */
export function AssigneeOptions({
  value,
  onPick,
  mode = "assign",
}: {
  /** user id, "me", "none" or null */
  value: string | null;
  onPick: (value: string | null) => void;
  /** "filter" adds Anyone and Me and returns the tokens "me" and "none". */
  mode?: "assign" | "filter";
}) {
  const { user } = useAuth();
  const { data: members = [], isLoading, isError } = useWorkspaceMembers();
  const filter = mode === "filter";
  const meId = user?.id ?? null;
  const isSelected = (id: string) => value === id || (filter && value === "me" && id === meId);

  return (
    <Command>
      <CommandInput placeholder={filter ? "Filter by assignee..." : "Assign to..."} />
      <CommandList>
        <CommandEmpty>No members found.</CommandEmpty>
        <CommandGroup>
          {filter && (
            <CommandItem value="Anyone" onSelect={() => onPick(null)}>
              <XIcon className="size-4 text-muted-foreground" />
              Anyone
              <Tick on={value === null} />
            </CommandItem>
          )}
          {filter && meId && (
            <CommandItem value="Me assigned to me" onSelect={() => onPick("me")}>
              <MemberAvatar member={{ name: user?.name ?? "Me", avatar_url: user?.avatarUrl || null }} className="size-4" />
              Me
              <Tick on={value === "me"} />
            </CommandItem>
          )}
          <CommandItem value="Unassigned no assignee" onSelect={() => onPick(filter ? "none" : null)}>
            <UserRoundXIcon className="size-4 text-muted-foreground" />
            Unassigned
            <Tick on={filter ? value === "none" : value === null} />
          </CommandItem>
          {isLoading && <div className="px-2 py-2 text-sm text-muted-foreground">Loading members...</div>}
          {isError && <div className="px-2 py-2 text-sm text-muted-foreground">Could not load members.</div>}
          {members
            .filter((m) => !(filter && m.user_id === meId))
            .map((m) => (
              <CommandItem key={m.user_id} value={`${m.name} ${m.user_id}`} onSelect={() => onPick(m.user_id)}>
                <MemberAvatar member={m} className="size-4" />
                <span className="truncate">{m.name}</span>
                {m.user_id === meId && <span className="text-xs text-muted-foreground">you</span>}
                <Tick on={isSelected(m.user_id)} />
              </CommandItem>
            ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

export function ProjectOptions({
  value,
  onPick,
  allowNone = true,
  allowCreate = true,
  noneLabel = "No project",
}: {
  value: string | null;
  onPick: (project: ProjectRef | null) => void;
  allowNone?: boolean;
  allowCreate?: boolean;
  noneLabel?: string;
}) {
  const { data, isLoading, isError } = useTaskProjects();
  const create = useCreateProject();
  const [search, setSearch] = useState("");
  const projects = data?.projects ?? [];
  const trimmed = search.trim();
  const canCreate = allowCreate && trimmed.length > 0 && trimmed.length <= 80 && !projects.some((p) => p.name.toLowerCase() === trimmed.toLowerCase());

  return (
    <Command>
      <CommandInput placeholder="Search projects..." value={search} onValueChange={setSearch} />
      <CommandList>
        <CommandEmpty>{canCreate ? "No project with that name." : "No projects found."}</CommandEmpty>
        <CommandGroup>
          {allowNone && (
            <CommandItem value={noneLabel} onSelect={() => onPick(null)}>
              <XIcon className="size-4 text-muted-foreground" />
              {noneLabel}
              <Tick on={value === null} />
            </CommandItem>
          )}
          {isLoading && <div className="px-2 py-2 text-sm text-muted-foreground">Loading projects...</div>}
          {isError && <div className="px-2 py-2 text-sm text-muted-foreground">Could not load projects.</div>}
          {projects.map((p) => (
            <CommandItem key={p.id} value={`${p.name} ${p.key}`} onSelect={() => onPick(p)}>
              <span className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: p.color ?? "hsl(var(--muted-foreground))" }} />
              <span className="truncate">{p.name}</span>
              <span className="text-xs text-muted-foreground">{p.key}</span>
              <Tick on={value === p.id} />
            </CommandItem>
          ))}
          {canCreate && (
            <CommandItem
              value={`create ${trimmed}`}
              forceMount
              disabled={create.isPending}
              onSelect={() => create.mutate(trimmed, { onSuccess: ({ project }) => onPick(project) })}
            >
              <PlusIcon className="size-4" />
              Create project &quot;{trimmed}&quot;
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/** A trigger that opens a picker. Clicks inside never reach the row or card that holds the trigger. */
export function PropertyPopover({
  trigger,
  children,
  align = "start",
  className,
}: {
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild onClick={(e) => e.stopPropagation()}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align={align} className={cn("w-60 p-0", className)} onClick={(e) => e.stopPropagation()}>
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

/** The same pickers in a small centered dialog, for the keyboard shortcuts s, p and a. */
export function PropertyDialog({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm gap-0 overflow-hidden p-0 [&>button]:hidden">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">Type to search, then press Enter.</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}
