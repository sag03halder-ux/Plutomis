"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertCircleIcon, CheckSquareIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Kbd } from "@/components/ui/kbd";
import { QuickCreateTaskDialog } from "@/components/tasks/QuickCreateTaskDialog";
import { TaskBoard, TaskBoardSkeleton } from "@/components/tasks/TaskBoard";
import { TaskDetailSheet } from "@/components/tasks/TaskDetailSheet";
import { TaskFilters } from "@/components/tasks/TaskFilters";
import { TaskList, TaskListSkeleton } from "@/components/tasks/TaskList";
import { AssigneeOptions, PriorityOptions, PropertyDialog, StatusOptions } from "@/components/tasks/pickers";
import { useTasks, useTaskActions } from "@/hooks/useTasks";
import { isTypingTarget } from "@/lib/shortcuts";
import type { TaskStatus } from "@/lib/api/tasks-api";
import {
  activeFilterCount,
  EMPTY_FILTERS,
  filtersToParams,
  flattenGroups,
  groupByStatus,
  isOpenStatus,
  matchesClientFilters,
  type TaskFilterState,
} from "@/lib/tasks";
import { cn } from "@/lib/utils";

type View = "list" | "board";
type Picker = "status" | "priority" | "assignee" | null;

const VIEWS: { value: View; label: string }[] = [
  { value: "list", label: "List" },
  { value: "board", label: "Board" },
];

export default function TasksPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view: View = searchParams.get("view") === "board" ? "board" : "list";
  const taskId = searchParams.get("task");
  const wantsNew = searchParams.get("new") === "1";

  const [filters, setFilters] = useState<TaskFilterState>(EMPTY_FILTERS);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [collapsed, setCollapsed] = useState<ReadonlySet<TaskStatus>>(new Set());
  const [creating, setCreating] = useState<{ status: TaskStatus } | null>(null);
  const [picker, setPicker] = useState<Picker>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const params = useMemo(() => filtersToParams(filters), [filters]);
  const { data, isPending: isLoading, isError, error, refetch, isFetching } = useTasks(params);
  const actions = useTaskActions();

  const tasks = useMemo(() => (data?.tasks ?? []).filter((t) => matchesClientFilters(t, filters)), [data, filters]);
  const order = useMemo(() => flattenGroups(groupByStatus(tasks), view === "list" ? collapsed : undefined), [tasks, collapsed, view]);
  const openCount = tasks.filter((t) => isOpenStatus(t.status)).length;
  const filtered = activeFilterCount(filters) > 0;

  // Keep focus and selection on tasks that still exist.
  useEffect(() => {
    const ids = new Set(tasks.map((t) => t.id));
    setSelected((prev) => (prev.size === 0 || [...prev].every((id) => ids.has(id)) ? prev : new Set([...prev].filter((id) => ids.has(id)))));
    setFocusedId((prev) => (prev && !ids.has(prev) ? null : prev));
  }, [tasks]);

  // ?new=1 (from the command menu) opens the create dialog once, then is removed.
  useEffect(() => {
    if (!wantsNew) return;
    setCreating({ status: "todo" });
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("new");
        return next;
      },
      { replace: true },
    );
  }, [wantsNew, setSearchParams]);

  const setParam = useCallback(
    (key: string, value: string | null, replace = false) =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace },
      ),
    [setSearchParams],
  );

  const openTask = useCallback((id: string) => setParam("task", id), [setParam]);
  const closeTask = useCallback(() => setParam("task", null), [setParam]);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleGroup = useCallback((status: TaskStatus) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  }, []);

  // Keep the focused row in view.
  useEffect(() => {
    if (!focusedId) return;
    document.querySelector(`[data-task-id="${CSS.escape(focusedId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [focusedId]);

  const move = (delta: 1 | -1) => {
    if (order.length === 0) return;
    const i = focusedId ? order.findIndex((t) => t.id === focusedId) : -1;
    const next = i < 0 ? (delta === 1 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, i + delta));
    setFocusedId(order[next]!.id);
  };

  const targets = (): string[] => (selected.size > 0 ? [...selected] : focusedId ? [focusedId] : []);
  const openPicker = (kind: Exclude<Picker, null>) => {
    if (targets().length > 0) setPicker(kind);
  };

  // Page shortcuts. They use their own listener (not useShortcuts) for two reasons: "g" starts the
  // app-wide go-to sequences (g c, g p, ...), so the second key must not also act as a task key and
  // must not be marked handled; and Enter must keep working on buttons and menu items.
  const lastG = useRef(0);
  const latest = useRef({ move, openPicker, focusedId, selectedSize: selected.size, toggleSelect, openTask });
  latest.current = { move, openPicker, focusedId, selectedSize: selected.size, toggleSelect, openTask };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      const afterG = Date.now() - lastG.current < 1000;
      if (key === "g") lastG.current = Date.now();
      if (isTypingTarget(e.target)) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      const cur = latest.current;
      const act = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (key === "enter") {
        const el = e.target instanceof HTMLElement ? e.target : null;
        if (!cur.focusedId || el?.closest('button, a, [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"]')) return;
        return act(() => cur.openTask(cur.focusedId!));
      }
      if (key === "escape") {
        if (cur.selectedSize > 0 || cur.focusedId) act(() => {
          setSelected(new Set());
          setFocusedId(null);
        });
        return;
      }
      if (key === "/") return act(() => searchRef.current?.focus());
      if (afterG) return;
      switch (key) {
        case "j":
          return act(() => cur.move(1));
        case "k":
          return act(() => cur.move(-1));
        case "x":
          return act(() => (cur.focusedId ? cur.toggleSelect(cur.focusedId) : cur.move(1)));
        case "c":
          return act(() => setCreating({ status: "todo" }));
        case "s":
          return act(() => cur.openPicker("status"));
        case "p":
          return act(() => cur.openPicker("priority"));
        case "a":
          return act(() => cur.openPicker("assignee"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const applyToTargets = (fn: (id: string) => void) => {
    targets().forEach(fn);
    setPicker(null);
  };

  const showBoard = view === "board";
  const emptyAll = !isLoading && !isError && tasks.length === 0;

  return (
    // The app shell already pads the page (p-5), so the page adds none of its own. The board is as tall as the screen under the header:
    // its horizontal scrollbar stays at the bottom of the screen and each column scrolls on its own (it used to sit right under the
    // tallest column, half way up the page when columns were short and far below the fold when they were long).
    <div className={cn("mx-auto flex w-full flex-col gap-6", showBoard ? "h-[calc(100svh-5.5rem)] max-w-none" : "max-w-5xl")}>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
          <p className="text-sm text-muted-foreground">
            {isLoading
              ? "Loading your team's tasks."
              : openCount > 0
                ? `${openCount} open task${openCount === 1 ? "" : "s"}${filtered ? " in this view" : ""}.`
                : "Follow-ups and to-dos for your team, linked to the records they belong to."}
          </p>
        </div>
        <Button onClick={() => setCreating({ status: "todo" })}>
          <PlusIcon /> New task
          <Kbd className="ml-1 border-primary-foreground/30 bg-primary-foreground/10 text-primary-foreground">C</Kbd>
        </Button>
      </div>

      {/* View switch, filters and search */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div role="tablist" aria-label="Task view" className="flex gap-1">
          {VIEWS.map((v) => {
            const active = view === v.value;
            return (
              <button
                key={v.value}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setParam("view", v.value === "list" ? null : v.value, true)}
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                  active ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {v.label}
              </button>
            );
          })}
        </div>
        <TaskFilters filters={filters} onChange={setFilters} searchRef={searchRef} />
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm">
          <span className="font-medium">{selected.size} selected</span>
          <Button variant="outline" size="sm" onClick={() => setPicker("status")}>
            Status <Kbd>S</Kbd>
          </Button>
          <Button variant="outline" size="sm" onClick={() => setPicker("priority")}>
            Priority <Kbd>P</Kbd>
          </Button>
          <Button variant="outline" size="sm" onClick={() => setPicker("assignee")}>
            Assignee <Kbd>A</Kbd>
          </Button>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setSelected(new Set())}>
            <XIcon /> Clear
          </Button>
        </div>
      )}

      {/* Content */}
      {isLoading ? (
        showBoard ? <TaskBoardSkeleton /> : <TaskListSkeleton />
      ) : isError ? (
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertCircleIcon />
            </EmptyMedia>
            <EmptyTitle>Could not load tasks</EmptyTitle>
            <EmptyDescription>{error instanceof Error ? error.message : "Something went wrong. Try again in a moment."}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={() => void refetch()} disabled={isFetching}>
              Try again
            </Button>
          </EmptyContent>
        </Empty>
      ) : emptyAll && !showBoard ? (
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckSquareIcon />
            </EmptyMedia>
            <EmptyTitle>{filtered ? "No tasks match your filters" : "No tasks yet"}</EmptyTitle>
            <EmptyDescription>
              {filtered ? "Try different filters, or clear them to see every task." : "Create a task for a follow-up, or add one from a campaign page."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {filtered ? (
              <Button variant="outline" onClick={() => setFilters(EMPTY_FILTERS)}>
                Clear filters
              </Button>
            ) : (
              <Button onClick={() => setCreating({ status: "todo" })}>
                <PlusIcon /> Create a task
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : showBoard ? (
        <TaskBoard tasks={tasks} actions={actions} focusedId={focusedId} onOpen={(t) => openTask(t.id)} onCreateIn={(status) => setCreating({ status })} />
      ) : (
        <TaskList
          tasks={tasks}
          collapsed={collapsed}
          onToggleGroup={toggleGroup}
          focusedId={focusedId}
          selected={selected}
          actions={actions}
          onOpen={(t) => openTask(t.id)}
          onFocus={setFocusedId}
          onToggleSelect={toggleSelect}
          onCreateIn={(status) => setCreating({ status })}
        />
      )}

      {data?.next_cursor && !isLoading && (
        <p className="text-center text-xs text-muted-foreground">Showing the first {data.tasks.length} tasks. Use the filters to narrow the list.</p>
      )}

      {/* Overlays */}
      <TaskDetailSheet taskId={taskId} onClose={closeTask} />

      <QuickCreateTaskDialog
        open={!!creating}
        onOpenChange={(open) => !open && setCreating(null)}
        defaultStatus={creating?.status}
        onCreated={(task) => setFocusedId(task.id)}
      />

      <PropertyDialog open={picker === "status"} onOpenChange={(o) => !o && setPicker(null)} title="Set status">
        <StatusOptions onPick={(s) => applyToTargets((id) => actions.setStatus(id, s))} />
      </PropertyDialog>
      <PropertyDialog open={picker === "priority"} onOpenChange={(o) => !o && setPicker(null)} title="Set priority">
        <PriorityOptions onPick={(p) => applyToTargets((id) => actions.setPriority(id, p))} />
      </PropertyDialog>
      <PropertyDialog open={picker === "assignee"} onOpenChange={(o) => !o && setPicker(null)} title="Assign to">
        <AssigneeOptions value={null} onPick={(userId) => applyToTargets((id) => actions.setAssignee(id, userId))} />
      </PropertyDialog>
    </div>
  );
}
