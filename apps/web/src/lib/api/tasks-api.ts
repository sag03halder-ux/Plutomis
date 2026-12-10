/**
 * Tasks: /api/v1/tasks, /api/v1/tasks/:id/{comments,links} and /api/v1/task-projects.
 * Shapes follow the W1 tasks contract (api-server routes/tasks). The workspace comes from the
 * `x-workspace-id` header that apiJson adds.
 */

import { apiJson } from "./http";

export type TaskStatus = "backlog" | "todo" | "in_progress" | "in_review" | "done" | "canceled";
/** 0 none, 1 urgent, 2 high, 3 medium, 4 low (Linear order). */
export type TaskPriority = 0 | 1 | 2 | 3 | 4;

export interface MemberRef {
  user_id: string;
  name: string;
  avatar_url: string | null;
}

export interface ProjectRef {
  id: string;
  name: string;
  key: string;
  color: string | null;
}

/** A linked record. Unresolved records come back with label "Unavailable" and a null href. */
export interface EntityRef {
  type: string;
  id: string;
  label: string;
  href: string | null;
}

export interface Task {
  id: string;
  number: number;
  /** `${project.key || "T"}-${number}` */
  key: string;
  title: string;
  /** May contain [Label](gp:type/id) refs. */
  description_md: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: MemberRef | null;
  project: ProjectRef | null;
  due_at: string | null;
  created_by: { type: "user" | "agent" | "system"; id: string; name: string };
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  sort_order: number;
  version: number;
  link_count: number;
  comment_count: number;
}

export interface TaskComment {
  id: string;
  task_id: string;
  author: MemberRef;
  body_md: string;
  created_at: string;
  updated_at: string;
  edited: boolean;
}

export interface ActivityItem {
  id: string;
  action: string;
  actor: { type: string; id: string; name: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any;
  occurred_at: string;
}

export interface TaskListParams {
  /** Comma separated statuses. */
  status?: string;
  /** "me", "none" or a user id. */
  assignee?: string;
  project_id?: string;
  priority?: string;
  linked_type?: string;
  linked_id?: string;
  q?: string;
  limit?: number;
  cursor?: string;
}

export interface TaskListResponse {
  success: boolean;
  tasks: Task[];
  next_cursor: string | null;
}

export interface TaskDetailResponse {
  success: boolean;
  task: Task;
  links: EntityRef[];
  comments: TaskComment[];
  activity: ActivityItem[];
}

export interface CreateTaskInput {
  title: string;
  description_md?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee_user_id?: string;
  project_id?: string;
  due_at?: string;
  links?: { type: string; id: string }[];
}

export interface TaskPatch {
  title?: string;
  description_md?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  /** null clears */
  assignee_user_id?: string | null;
  project_id?: string | null;
  due_at?: string | null;
  sort_order?: number;
}

export type TaskProject = ProjectRef & { open_count: number };

function toQuery(params: TaskListParams): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

const enc = encodeURIComponent;

export function listTasks(params: TaskListParams, signal?: AbortSignal): Promise<TaskListResponse> {
  return apiJson<TaskListResponse>(`/api/v1/tasks${toQuery(params)}`, { signal });
}

export function getTask(id: string, signal?: AbortSignal): Promise<TaskDetailResponse> {
  return apiJson<TaskDetailResponse>(`/api/v1/tasks/${enc(id)}`, { signal });
}

export function createTask(input: CreateTaskInput): Promise<{ success: boolean; task: Task }> {
  return apiJson("/api/v1/tasks", { method: "POST", body: input });
}

/** A 409 with code `stale` means the version was out of date; ApiError.body then holds `{ task }`. */
export function updateTask(id: string, version: number, patch: TaskPatch): Promise<{ success: boolean; task: Task }> {
  return apiJson(`/api/v1/tasks/${enc(id)}`, { method: "PATCH", body: { version, ...patch } });
}

export function deleteTask(id: string): Promise<{ success: boolean }> {
  return apiJson(`/api/v1/tasks/${enc(id)}`, { method: "DELETE" });
}

export function addTaskComment(taskId: string, body_md: string): Promise<{ success: boolean; comment: TaskComment }> {
  return apiJson(`/api/v1/tasks/${enc(taskId)}/comments`, { method: "POST", body: { body_md } });
}

export function editTaskComment(
  taskId: string,
  commentId: string,
  body_md: string,
): Promise<{ success: boolean; comment: TaskComment }> {
  return apiJson(`/api/v1/tasks/${enc(taskId)}/comments/${enc(commentId)}`, { method: "PATCH", body: { body_md } });
}

export function deleteTaskComment(taskId: string, commentId: string): Promise<{ success: boolean }> {
  return apiJson(`/api/v1/tasks/${enc(taskId)}/comments/${enc(commentId)}`, { method: "DELETE" });
}

export function addTaskLink(taskId: string, link: { type: string; id: string }): Promise<{ success: boolean; links: EntityRef[] }> {
  return apiJson(`/api/v1/tasks/${enc(taskId)}/links`, { method: "POST", body: link });
}

export function removeTaskLink(taskId: string, link: { type: string; id: string }): Promise<{ success: boolean; links: EntityRef[] }> {
  return apiJson(`/api/v1/tasks/${enc(taskId)}/links`, { method: "DELETE", body: link });
}

export function listTaskProjects(signal?: AbortSignal): Promise<{ success: boolean; projects: TaskProject[] }> {
  return apiJson("/api/v1/task-projects", { signal });
}

export function createTaskProject(input: { name: string; key?: string; color?: string }): Promise<{ success: boolean; project: ProjectRef }> {
  return apiJson("/api/v1/task-projects", { method: "POST", body: input });
}
