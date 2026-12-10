/**
 * Task vocabulary and pure helpers shared by the Tasks page, the detail sheet, the quick create
 * dialog and the LinkedTasks card. No React in here, so it is easy to test.
 */

import { format, isPast, parseISO } from "date-fns";
import type { ActivityItem, Task, TaskListParams, TaskPriority, TaskStatus } from "@/lib/api/tasks-api";

export const TASK_STATUSES: { value: TaskStatus; label: string }[] = [
  { value: "backlog", label: "Backlog" },
  { value: "todo", label: "Todo" },
  { value: "in_progress", label: "In progress" },
  { value: "in_review", label: "In review" },
  { value: "done", label: "Done" },
  { value: "canceled", label: "Canceled" },
];

export const TASK_PRIORITIES: { value: TaskPriority; label: string }[] = [
  { value: 0, label: "No priority" },
  { value: 1, label: "Urgent" },
  { value: 2, label: "High" },
  { value: 3, label: "Medium" },
  { value: 4, label: "Low" },
];

export const statusLabel = (s: TaskStatus) => TASK_STATUSES.find((x) => x.value === s)?.label ?? s;
export const priorityLabel = (p: TaskPriority) => TASK_PRIORITIES.find((x) => x.value === p)?.label ?? "No priority";

export const isOpenStatus = (s: TaskStatus) => s !== "done" && s !== "canceled";

/** Server order inside a status group: sort_order ascending, then newest number first. */
export function compareTasks(a: Task, b: Task): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  return b.number - a.number;
}

export function groupByStatus(tasks: Task[]): Record<TaskStatus, Task[]> {
  const groups = Object.fromEntries(TASK_STATUSES.map((s) => [s.value, [] as Task[]])) as Record<TaskStatus, Task[]>;
  for (const task of tasks) (groups[task.status] ?? (groups[task.status] = [])).push(task);
  for (const key of Object.keys(groups) as TaskStatus[]) groups[key].sort(compareTasks);
  return groups;
}

/** Tasks in the order the list shows them: status groups top to bottom, then within each group. */
export function flattenGroups(groups: Record<TaskStatus, Task[]>, collapsed?: ReadonlySet<TaskStatus>): Task[] {
  return TASK_STATUSES.flatMap((s) => (collapsed?.has(s.value) ? [] : groups[s.value] ?? []));
}

// Filters

export interface TaskFilterState {
  status: TaskStatus[];
  priority: TaskPriority[];
  /** "me", "none" or a user id. null means anyone. */
  assignee: string | null;
  projectId: string | null;
  q: string;
}

export const EMPTY_FILTERS: TaskFilterState = { status: [], priority: [], assignee: null, projectId: null, q: "" };

export function activeFilterCount(f: TaskFilterState): number {
  return (f.status.length ? 1 : 0) + (f.priority.length ? 1 : 0) + (f.assignee ? 1 : 0) + (f.projectId ? 1 : 0) + (f.q.trim() ? 1 : 0);
}

/** What goes to the server. Status and priority are filtered again on the client, so the view stays right after an edit. */
export function filtersToParams(f: TaskFilterState, limit = 500): TaskListParams {
  return {
    limit,
    ...(f.status.length ? { status: f.status.join(",") } : {}),
    ...(f.priority.length === 1 ? { priority: String(f.priority[0]) } : {}),
    ...(f.assignee ? { assignee: f.assignee } : {}),
    ...(f.projectId ? { project_id: f.projectId } : {}),
    ...(f.q.trim() ? { q: f.q.trim() } : {}),
  };
}

export function matchesClientFilters(task: Task, f: TaskFilterState): boolean {
  if (f.status.length && !f.status.includes(task.status)) return false;
  if (f.priority.length && !f.priority.includes(task.priority)) return false;
  return true;
}

// Dates

/** Due dates are stored as a UTC instant. A picked day becomes 17:00 local time on that day. */
export function dateInputToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 17, 0, 0).toISOString();
}

export function isoToDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = parseISO(iso);
  return Number.isNaN(d.getTime()) ? "" : format(d, "yyyy-MM-dd");
}

export function formatDue(iso: string): string {
  const d = parseISO(iso);
  if (Number.isNaN(d.getTime())) return "";
  return format(d, d.getFullYear() === new Date().getFullYear() ? "MMM d" : "MMM d, yyyy");
}

export function isOverdue(task: Pick<Task, "due_at" | "status">): boolean {
  if (!task.due_at || !isOpenStatus(task.status)) return false;
  const d = parseISO(task.due_at);
  return !Number.isNaN(d.getTime()) && isPast(d);
}

// Reordering

const GAP = 1024;

/**
 * New sort_order values after moving a card to `index` inside `column` (the column without the moved
 * card). Returns the moved card's value, plus renumbered values for the other cards when there was
 * no room between the neighbours (equal or adjacent values).
 */
export function computeSortOrders(
  column: Pick<Task, "id" | "sort_order">[],
  index: number,
  movedId: string,
): Record<string, number> {
  const prev = column[index - 1];
  const next = column[index];
  if (!prev && !next) return { [movedId]: 0 };
  if (!prev) return { [movedId]: next!.sort_order - GAP };
  if (!next) return { [movedId]: prev.sort_order + GAP };
  if (next.sort_order - prev.sort_order >= 2) {
    return { [movedId]: Math.floor((prev.sort_order + next.sort_order) / 2) };
  }
  // No room: renumber the whole column in its new order.
  const result: Record<string, number> = {};
  const order = [...column.slice(0, index).map((t) => t.id), movedId, ...column.slice(index).map((t) => t.id)];
  const current = new Map(column.map((t) => [t.id, t.sort_order]));
  order.forEach((id, i) => {
    const value = i * GAP;
    if (id === movedId || current.get(id) !== value) result[id] = value;
  });
  return result;
}

// Records

/** In-app path for a record type, used when the server did not send an href (refs inside text). */
export function entityHref(type: string, id: string): string | null {
  switch (type) {
    case "task":
      return `/tasks?task=${encodeURIComponent(id)}`;
    case "campaign":
      return `/campaigndetails?id=${encodeURIComponent(id)}`;
    case "lead_sheet":
      return `/lead-sheets/${encodeURIComponent(id)}`;
    case "lead":
      return "/leads";
    case "post":
    case "proposal":
      return "/posts";
    default:
      return null;
  }
}

export const LINKABLE_TYPES: { value: string; label: string }[] = [
  { value: "lead", label: "Lead" },
  { value: "lead_sheet", label: "Lead sheet" },
  { value: "campaign", label: "Campaign" },
  { value: "post", label: "Post" },
  { value: "proposal", label: "Proposal" },
  { value: "task", label: "Task" },
];

// Activity

const humanize = (s: string) => s.replace(/_/g, " ");

function valueText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "none";
  return humanize(String(v));
}

/** One line for the activity list. The payload shape is loose, so read it defensively. */
export function describeActivity(item: ActivityItem): string {
  const p = item.payload && typeof item.payload === "object" ? item.payload : {};
  switch (item.action) {
    case "task_created":
    case "created":
      return "created this task";
    case "task_done":
      return "completed this task";
    case "note_added":
      return "commented";
    case "status_changed": {
      const from = p.from ?? p.old ?? p.previous;
      const to = p.to ?? p.new ?? p.status;
      return to !== undefined ? `changed status${from !== undefined ? ` from ${valueText(from)}` : ""} to ${valueText(to)}` : "changed the status";
    }
    case "property_changed": {
      const field = p.field ?? p.property ?? p.key;
      const to = p.to ?? p.new ?? p.value;
      if (field) return `changed ${humanize(String(field))}${to !== undefined ? ` to ${valueText(to)}` : ""}`;
      return "changed a property";
    }
    case "updated": {
      const fields = Array.isArray(p.fields) ? p.fields : Array.isArray(p.changed) ? p.changed : null;
      return fields && fields.length ? `updated ${fields.map(humanize).join(", ")}` : "updated this task";
    }
    default:
      return humanize(item.action);
  }
}
