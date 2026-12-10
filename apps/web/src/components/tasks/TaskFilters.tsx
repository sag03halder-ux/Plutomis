"use client";

import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { CheckIcon, FlagIcon, FolderIcon, ListFilterIcon, SearchIcon, UserIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Kbd } from "@/components/ui/kbd";
import { PriorityIcon, StatusIcon } from "@/components/tasks/icons";
import { AssigneeOptions, ProjectOptions } from "@/components/tasks/pickers";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useTaskProjects } from "@/hooks/useTasks";
import type { TaskPriority, TaskStatus } from "@/lib/api/tasks-api";
import { activeFilterCount, EMPTY_FILTERS, TASK_PRIORITIES, TASK_STATUSES, type TaskFilterState } from "@/lib/tasks";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";

function FilterButton({
  icon,
  label,
  summary,
  children,
  width = "w-60",
}: {
  icon: ReactNode;
  label: string;
  summary?: string | null;
  children: (close: () => void) => ReactNode;
  width?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn("gap-1.5 font-normal", summary && "bg-accent")}>
          {icon}
          {label}
          {summary && <span className="max-w-28 truncate text-xs font-medium text-primary">{summary}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className={cn("p-0", width)}>
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

function MultiOptions<T extends string | number>({
  options,
  selected,
  onToggle,
  placeholder,
}: {
  options: { value: T; label: string; icon: ReactNode }[];
  selected: T[];
  onToggle: (v: T) => void;
  placeholder: string;
}) {
  return (
    <Command>
      <CommandInput placeholder={placeholder} />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        <CommandGroup>
          {options.map((o) => (
            <CommandItem key={String(o.value)} value={o.label} onSelect={() => onToggle(o.value)}>
              {o.icon}
              {o.label}
              <CheckIcon className={cn("ml-auto size-4", selected.includes(o.value) ? "opacity-100" : "opacity-0")} />
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

interface TaskFiltersProps {
  filters: TaskFilterState;
  onChange: (next: TaskFilterState) => void;
  searchRef?: RefObject<HTMLInputElement>;
}

export function TaskFilters({ filters, onChange, searchRef }: TaskFiltersProps) {
  const { user } = useAuth();
  const { data: members = [] } = useWorkspaceMembers();
  const { data: projectData } = useTaskProjects();
  const [search, setSearch] = useState(filters.q);

  // Debounce the search box into the filters. Also follows a reset from outside.
  useEffect(() => setSearch(filters.q), [filters.q]);
  useEffect(() => {
    if (search === filters.q) return;
    const t = setTimeout(() => onChange({ ...filters, q: search }), 250);
    return () => clearTimeout(t);
  }, [search, filters, onChange]);

  const assigneeSummary =
    filters.assignee === "me"
      ? "Me"
      : filters.assignee === "none"
        ? "Unassigned"
        : filters.assignee
          ? members.find((m) => m.user_id === filters.assignee)?.name ?? (filters.assignee === user?.id ? "Me" : "Member")
          : null;
  const projectSummary = filters.projectId ? projectData?.projects.find((p) => p.id === filters.projectId)?.name ?? "Project" : null;
  const count = activeFilterCount(filters);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:w-64">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchRef}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              if (search) setSearch("");
              else e.currentTarget.blur();
            }
          }}
          placeholder="Search tasks..."
          aria-label="Search tasks"
          className="h-9 pl-9 pr-8"
        />
        {!search && <Kbd className="absolute right-2 top-1/2 -translate-y-1/2">/</Kbd>}
      </div>

      <FilterButton
        icon={<ListFilterIcon />}
        label="Status"
        summary={filters.status.length ? (filters.status.length === 1 ? TASK_STATUSES.find((s) => s.value === filters.status[0])?.label : `${filters.status.length} selected`) : null}
      >
        {() => (
          <MultiOptions<TaskStatus>
            placeholder="Filter status..."
            selected={filters.status}
            onToggle={(v) => onChange({ ...filters, status: toggle(filters.status, v) })}
            options={TASK_STATUSES.map((s) => ({ value: s.value, label: s.label, icon: <StatusIcon status={s.value} /> }))}
          />
        )}
      </FilterButton>

      <FilterButton icon={<UserIcon />} label="Assignee" summary={assigneeSummary}>
        {(close) => (
          <AssigneeOptions
            mode="filter"
            value={filters.assignee}
            onPick={(v) => {
              onChange({ ...filters, assignee: v });
              close();
            }}
          />
        )}
      </FilterButton>

      <FilterButton icon={<FolderIcon />} label="Project" summary={projectSummary}>
        {(close) => (
          <ProjectOptions
            value={filters.projectId}
            noneLabel="Any project"
            allowCreate={false}
            onPick={(p) => {
              onChange({ ...filters, projectId: p?.id ?? null });
              close();
            }}
          />
        )}
      </FilterButton>

      <FilterButton
        icon={<FlagIcon />}
        label="Priority"
        summary={filters.priority.length ? (filters.priority.length === 1 ? TASK_PRIORITIES.find((p) => p.value === filters.priority[0])?.label : `${filters.priority.length} selected`) : null}
      >
        {() => (
          <MultiOptions<TaskPriority>
            placeholder="Filter priority..."
            selected={filters.priority}
            onToggle={(v) => onChange({ ...filters, priority: toggle(filters.priority, v) })}
            options={TASK_PRIORITIES.map((p) => ({ value: p.value, label: p.label, icon: <PriorityIcon priority={p.value} /> }))}
          />
        )}
      </FilterButton>

      {count > 0 && (
        <Button variant="ghost" className="gap-1 text-muted-foreground" onClick={() => onChange(EMPTY_FILTERS)}>
          <XIcon />
          Clear
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{count}</span>
        </Button>
      )}
    </div>
  );
}
