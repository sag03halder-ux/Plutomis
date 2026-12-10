"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { PriorityIcon, TaskStatusBadge } from "@/components/tasks/icons";
import { Chips, DueText } from "@/components/tasks/TaskList";
import type { useTaskActions } from "@/hooks/useTasks";
import type { Task, TaskStatus } from "@/lib/api/tasks-api";
import { computeSortOrders, groupByStatus, TASK_STATUSES } from "@/lib/tasks";
import { cn } from "@/lib/utils";

type Columns = Record<TaskStatus, string[]>;

const columnId = (s: TaskStatus) => `col:${s}`;
const statusOfColumn = (id: unknown): TaskStatus | null =>
  typeof id === "string" && id.startsWith("col:") ? (id.slice(4) as TaskStatus) : null;

function CardBody({ task, overlay }: { task: Task; overlay?: boolean }) {
  return (
    <div className={cn("rounded-xl border bg-card p-3 text-sm transition-colors hover:border-foreground/20", overlay && "rotate-1 border-primary/40 shadow-lg")}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <PriorityIcon priority={task.priority} className="size-3.5" />
        <span className="font-mono">{task.key}</span>
        <span className="ml-auto" />
        {task.assignee && <MemberAvatar member={task.assignee} className="size-5" />}
      </div>
      <p className="mt-1.5 line-clamp-3 break-words font-medium leading-snug">{task.title}</p>
      {(task.link_count > 0 || task.comment_count > 0 || task.due_at || task.project) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Chips task={task} />
          {task.project && <span className="max-w-24 truncate rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{task.project.name}</span>}
          <DueText task={task} className="ml-auto" />
        </div>
      )}
    </div>
  );
}

function BoardCard({ task, onOpen, focused }: { task: Task; onOpen: (t: Task) => void; focused: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <div
      ref={setNodeRef}
      data-task-id={task.id}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("cursor-grab touch-none rounded-xl active:cursor-grabbing", isDragging && "opacity-40", focused && "[&>div]:border-primary/60")}
      onClick={() => onOpen(task)}
      {...attributes}
      {...listeners}
    >
      <CardBody task={task} />
    </div>
  );
}

function BoardColumn({
  status,
  ids,
  tasksById,
  onOpen,
  onCreateIn,
  focusedId,
}: {
  status: TaskStatus;
  ids: string[];
  tasksById: Map<string, Task>;
  onOpen: (t: Task) => void;
  onCreateIn: (s: TaskStatus) => void;
  focusedId: string | null;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: columnId(status) });
  const label = TASK_STATUSES.find((s) => s.value === status)!.label;
  return (
    <section className="flex max-h-full w-72 shrink-0 flex-col rounded-xl border bg-muted/30" aria-label={label}>
      <header className="flex shrink-0 items-center gap-2 px-3 py-2.5">
        <h3 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <TaskStatusBadge status={status} />
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{ids.length}</span>
        </h3>
        <Button variant="ghost" size="icon" className="ml-auto size-7" onClick={() => onCreateIn(status)} aria-label={`New task in ${label}`}>
          <PlusIcon />
        </Button>
      </header>
      <div ref={setNodeRef} className={cn("flex min-h-24 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-b-xl p-2 pt-0 transition-colors", isOver && "bg-accent/60")}>
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {ids.map((id) => {
            const task = tasksById.get(id);
            return task ? <BoardCard key={id} task={task} onOpen={onOpen} focused={focusedId === id} /> : null;
          })}
        </SortableContext>
        {ids.length === 0 && <div className="rounded-xl border border-dashed p-4 text-center text-xs text-muted-foreground">No tasks. Drop one here.</div>}
      </div>
    </section>
  );
}

interface TaskBoardProps {
  tasks: Task[];
  actions: ReturnType<typeof useTaskActions>;
  onOpen: (task: Task) => void;
  onCreateIn: (status: TaskStatus) => void;
  focusedId?: string | null;
}

export function TaskBoard({ tasks, actions, onOpen, onCreateIn, focusedId = null }: TaskBoardProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const base = useMemo(() => {
    const groups = groupByStatus(tasks);
    return Object.fromEntries(TASK_STATUSES.map((s) => [s.value, groups[s.value].map((t) => t.id)])) as Columns;
  }, [tasks]);
  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  // While a card is dragged (and until the optimistic update lands) the columns are held here.
  const [live, setLive] = useState<Columns | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const awaitingCache = useRef(false);
  const columns = live ?? base;

  useEffect(() => {
    if (awaitingCache.current) {
      awaitingCache.current = false;
      setLive(null);
    }
  }, [tasks]);

  const findColumn = (cols: Columns, id: string): TaskStatus | null => {
    const asColumn = statusOfColumn(id);
    if (asColumn) return asColumn;
    return TASK_STATUSES.find((s) => cols[s.value].includes(id))?.value ?? null;
  };

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setLive(base);
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    setLive((cols) => {
      if (!cols) return cols;
      const from = findColumn(cols, String(active.id));
      const to = findColumn(cols, String(over.id));
      if (!from || !to || from === to) return cols;
      const overIndex = cols[to].indexOf(String(over.id));
      const insertAt = overIndex >= 0 ? overIndex : cols[to].length;
      return {
        ...cols,
        [from]: cols[from].filter((id) => id !== active.id),
        [to]: [...cols[to].slice(0, insertAt), String(active.id), ...cols[to].slice(insertAt)],
      };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    const cols = live;
    const id = String(active.id);
    const moved = tasksById.get(id);
    if (!cols || !over || !moved) {
      setLive(null);
      return;
    }
    const to = findColumn(cols, id);
    if (!to) {
      setLive(null);
      return;
    }
    // Apply the final position inside the column the card ended in.
    let finalIds = cols[to];
    if (String(over.id) !== id) {
      const from = finalIds.indexOf(id);
      const target = finalIds.indexOf(String(over.id));
      if (from >= 0 && target >= 0 && from !== target) {
        finalIds = [...finalIds];
        finalIds.splice(from, 1);
        finalIds.splice(target, 0, id);
      }
    }
    const index = finalIds.indexOf(id);
    const unchanged = to === moved.status && index === base[to].indexOf(id);
    if (unchanged) {
      setLive(null);
      return;
    }
    const others = finalIds.filter((x) => x !== id).map((x) => tasksById.get(x)!).filter(Boolean);
    const orders = computeSortOrders(others, index, id);
    setLive({ ...cols, [to]: finalIds });
    awaitingCache.current = true;
    // Safety net: never leave the board pinned to local state.
    window.setTimeout(() => {
      if (awaitingCache.current) {
        awaitingCache.current = false;
        setLive(null);
      }
    }, 2000);
    for (const [taskId, sort_order] of Object.entries(orders)) {
      actions.update(taskId, taskId === id && to !== moved.status ? { status: to, sort_order } : { sort_order });
    }
  };

  const activeTask = activeId ? tasksById.get(activeId) ?? null : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setActiveId(null);
        setLive(null);
      }}
    >
      <div className="flex min-h-80 flex-1 items-start gap-3 overflow-x-auto pb-2">
        {TASK_STATUSES.map((s) => (
          <BoardColumn key={s.value} status={s.value} ids={columns[s.value]} tasksById={tasksById} onOpen={onOpen} onCreateIn={onCreateIn} focusedId={focusedId} />
        ))}
      </div>
      <DragOverlay>{activeTask ? <CardBody task={activeTask} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}

export function TaskBoardSkeleton() {
  return (
    <div className="flex min-h-80 flex-1 items-start gap-3 overflow-x-auto pb-2" aria-busy="true" aria-label="Loading tasks">
      {TASK_STATUSES.map((s, c) => (
        <div key={s.value} className="w-72 shrink-0 space-y-2.5 rounded-xl border bg-muted/30 p-2">
          <Skeleton className="h-5 w-28 rounded-full" />
          {Array.from({ length: 3 - (c % 3) }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full rounded-xl" />
          ))}
        </div>
      ))}
    </div>
  );
}
