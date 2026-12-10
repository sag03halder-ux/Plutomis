"use client";

import { memo } from "react";
import { ChevronDownIcon, LinkIcon, MessageSquareIcon, PlusIcon, UserIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { PriorityIcon, TaskStatusBadge } from "@/components/tasks/icons";
import { AssigneeOptions, PriorityOptions, PropertyPopover, StatusOptions } from "@/components/tasks/pickers";
import { useTaskActions } from "@/hooks/useTasks";
import type { Task, TaskStatus } from "@/lib/api/tasks-api";
import { formatDue, groupByStatus, isOverdue, priorityLabel, statusLabel, TASK_STATUSES } from "@/lib/tasks";
import { cn } from "@/lib/utils";

type Actions = ReturnType<typeof useTaskActions>;

export function DueText({ task, className }: { task: Pick<Task, "due_at" | "status">; className?: string }) {
  if (!task.due_at) return null;
  const overdue = isOverdue(task);
  return (
    <span className={cn("whitespace-nowrap text-xs", overdue ? "font-medium text-red-600 dark:text-red-400" : "text-muted-foreground", className)}>
      {overdue ? "Overdue " : ""}
      {formatDue(task.due_at)}
    </span>
  );
}

export function Chips({ task }: { task: Pick<Task, "link_count" | "comment_count"> }) {
  return (
    <>
      {task.link_count > 0 && (
        <span className="inline-flex items-center gap-0.5 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground" title={`${task.link_count} linked`}>
          <LinkIcon className="size-3" />
          {task.link_count}
        </span>
      )}
      {task.comment_count > 0 && (
        <span className="inline-flex items-center gap-0.5 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground" title={`${task.comment_count} comments`}>
          <MessageSquareIcon className="size-3" />
          {task.comment_count}
        </span>
      )}
    </>
  );
}

export function AssigneeAvatar({ task, actions }: { task: Task; actions: Actions }) {
  return (
    <PropertyPopover
      align="end"
      trigger={
        <button type="button" className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={task.assignee ? `Assignee ${task.assignee.name}` : "Assign"}>
          {task.assignee ? (
            <MemberAvatar member={task.assignee} />
          ) : (
            <span className="flex size-6 items-center justify-center rounded-full border border-dashed text-muted-foreground">
              <UserIcon className="size-3" />
            </span>
          )}
        </button>
      }
    >
      {(close) => (
        <AssigneeOptions
          value={task.assignee?.user_id ?? null}
          onPick={(id) => {
            actions.setAssignee(task.id, id);
            close();
          }}
        />
      )}
    </PropertyPopover>
  );
}

interface RowProps {
  task: Task;
  focused: boolean;
  selected: boolean;
  actions: Actions;
  onOpen: (task: Task) => void;
  onFocus: (id: string) => void;
  onToggleSelect: (id: string) => void;
}

const TaskRow = memo(function TaskRow({ task, focused, selected, actions, onOpen, onFocus, onToggleSelect }: RowProps) {
  const closed = task.status === "done" || task.status === "canceled";
  return (
    <div
      role="row"
      data-task-id={task.id}
      aria-selected={selected}
      onClick={() => {
        onFocus(task.id);
        onOpen(task);
      }}
      className={cn(
        "group flex cursor-pointer items-center gap-3 rounded-xl border bg-card px-3 py-2.5 text-sm transition-colors hover:border-foreground/20 hover:bg-muted/30",
        selected && "border-primary/40 bg-primary/5",
        focused && "border-primary/60 bg-muted/40",
      )}
    >
      <div className="flex w-4 shrink-0 items-center justify-center" onClick={(e) => e.stopPropagation()}>
        <Checkbox
          checked={selected}
          onCheckedChange={() => onToggleSelect(task.id)}
          aria-label={`Select ${task.key}`}
          className={cn(!selected && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
        />
      </div>
      <PropertyPopover
        trigger={
          <button type="button" aria-label={`Priority: ${priorityLabel(task.priority)}`} title={priorityLabel(task.priority)} className="rounded p-0.5 hover:bg-accent">
            <PriorityIcon priority={task.priority} />
          </button>
        }
      >
        {(close) => (
          <PriorityOptions
            value={task.priority}
            onPick={(p) => {
              actions.setPriority(task.id, p);
              close();
            }}
          />
        )}
      </PropertyPopover>
      {/* on a phone the key gave way to nothing: the title was cut to its first letter */}
      <span className="hidden w-14 shrink-0 font-mono text-xs text-muted-foreground sm:inline">{task.key}</span>
      <span className={cn("min-w-0 flex-1 truncate font-medium", closed && "font-normal text-muted-foreground")}>{task.title}</span>
      <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
        <Chips task={task} />
      </div>
      {task.project && (
        <span className="hidden max-w-32 shrink-0 truncate text-xs text-muted-foreground md:inline">{task.project.name}</span>
      )}
      <DueText task={task} className="hidden w-24 shrink-0 text-right sm:inline" />
      <PropertyPopover
        align="end"
        trigger={
          <button type="button" aria-label={`Status: ${statusLabel(task.status)}`} className="shrink-0 rounded-full">
            <TaskStatusBadge status={task.status} className="cursor-pointer hover:brightness-95" />
          </button>
        }
      >
        {(close) => (
          <StatusOptions
            value={task.status}
            onPick={(s) => {
              actions.setStatus(task.id, s);
              close();
            }}
          />
        )}
      </PropertyPopover>
      <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
        <AssigneeAvatar task={task} actions={actions} />
      </div>
    </div>
  );
});

interface TaskListProps {
  tasks: Task[];
  collapsed: ReadonlySet<TaskStatus>;
  onToggleGroup: (status: TaskStatus) => void;
  focusedId: string | null;
  selected: ReadonlySet<string>;
  actions: Actions;
  onOpen: (task: Task) => void;
  onFocus: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onCreateIn: (status: TaskStatus) => void;
}

export function TaskList({ tasks, collapsed, onToggleGroup, focusedId, selected, actions, onOpen, onFocus, onToggleSelect, onCreateIn }: TaskListProps) {
  const groups = groupByStatus(tasks);
  return (
    <div className="space-y-8" role="table" aria-label="Tasks">
      {TASK_STATUSES.filter((s) => groups[s.value].length > 0).map((s) => {
        const open = !collapsed.has(s.value);
        return (
          <Collapsible key={s.value} open={open} onOpenChange={() => onToggleGroup(s.value)} asChild>
            <section className="space-y-3">
              <div className="flex items-center gap-2">
                <CollapsibleTrigger className="flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
                  <ChevronDownIcon className={cn("size-4 transition-transform", !open && "-rotate-90")} />
                  {s.label}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{groups[s.value].length}</span>
                </CollapsibleTrigger>
                <Button variant="ghost" size="icon" className="ml-auto size-7" onClick={() => onCreateIn(s.value)} aria-label={`New task in ${s.label}`}>
                  <PlusIcon />
                </Button>
              </div>
              <CollapsibleContent className="space-y-2.5">
                {groups[s.value].map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    focused={focusedId === task.id}
                    selected={selected.has(task.id)}
                    actions={actions}
                    onOpen={onOpen}
                    onFocus={onFocus}
                    onToggleSelect={onToggleSelect}
                  />
                ))}
              </CollapsibleContent>
            </section>
          </Collapsible>
        );
      })}
    </div>
  );
}

export function TaskListSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading tasks">
      {[3, 2].map((rows, g) => (
        <div key={g} className="space-y-3">
          <Skeleton className="h-5 w-32" />
          <div className="space-y-2.5">
            {Array.from({ length: rows }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full rounded-xl" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
