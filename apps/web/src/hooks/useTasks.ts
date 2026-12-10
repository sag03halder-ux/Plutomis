import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { ApiError } from "@/lib/api/http";
import {
  addTaskComment,
  addTaskLink,
  createTask,
  createTaskProject,
  deleteTask,
  deleteTaskComment,
  editTaskComment,
  getTask,
  listTaskProjects,
  listTasks,
  removeTaskLink,
  updateTask,
  type CreateTaskInput,
  type ProjectRef,
  type Task,
  type TaskDetailResponse,
  type TaskListParams,
  type TaskListResponse,
  type TaskPatch,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/api/tasks-api";
import { queryKeys } from "@/lib/query";

// Queries

export function useTasks(params: TaskListParams, options: { enabled?: boolean } = {}) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.tasks.list(workspaceId, params),
    queryFn: ({ signal }) => listTasks(params, signal),
    enabled: !!workspaceId && options.enabled !== false,
    // Keep the old rows on screen while a search or filter change loads.
    placeholderData: keepPreviousData,
  });
}

export function useTask(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.tasks.detail(workspaceId, id ?? ""),
    queryFn: ({ signal }) => getTask(id!, signal),
    enabled: !!workspaceId && !!id,
  });
}

export function useTaskProjects() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.tasks.projects(workspaceId),
    queryFn: ({ signal }) => listTaskProjects(signal),
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

// Cache helpers

type Snapshot = [readonly unknown[], TaskListResponse | undefined][];

function patchTaskInCaches(qc: QueryClient, ws: string | null, id: string, fn: (t: Task) => Task) {
  qc.setQueriesData<TaskListResponse>({ queryKey: queryKeys.tasks.lists(ws) }, (old) =>
    old ? { ...old, tasks: old.tasks.map((t) => (t.id === id ? fn(t) : t)) } : old,
  );
  qc.setQueryData<TaskDetailResponse>(queryKeys.tasks.detail(ws, id), (old) => (old ? { ...old, task: fn(old.task) } : old));
}

function findTask(qc: QueryClient, ws: string | null, id: string): Task | undefined {
  const detail = qc.getQueryData<TaskDetailResponse>(queryKeys.tasks.detail(ws, id));
  if (detail) return detail.task;
  for (const [, data] of qc.getQueriesData<TaskListResponse>({ queryKey: queryKeys.tasks.lists(ws) })) {
    const hit = data?.tasks.find((t) => t.id === id);
    if (hit) return hit;
  }
  return undefined;
}

// One write at a time per task, so each PATCH carries the version the previous one returned.
const queues = new Map<string, Promise<unknown>>();
function enqueue<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
  queues.set(id, next);
  next
    .finally(() => {
      if (queues.get(id) === next) queues.delete(id);
    })
    .catch(() => undefined);
  return next;
}

// Mutations

export interface UpdateTaskVars {
  id: string;
  patch: TaskPatch;
  /** What the cached task should look like right away (resolved assignee or project objects, and so on). */
  optimistic?: Partial<Task>;
}

const UPDATE_KEY = ["tasks", "update"] as const;

export function useUpdateTask() {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();

  return useMutation({
    mutationKey: UPDATE_KEY,
    mutationFn: ({ id, patch }: UpdateTaskVars) =>
      enqueue(id, () => {
        const version = findTask(qc, ws, id)?.version;
        if (version === undefined) throw new ApiError("Task not loaded", 0);
        return updateTask(id, version, patch);
      }),
    onMutate: async ({ id, patch, optimistic }) => {
      await qc.cancelQueries({ queryKey: queryKeys.tasks.all(ws) });
      const before = findTask(qc, ws, id);
      const changes: Partial<Task> = { ...patchToTaskFields(patch), ...optimistic };
      // Remember only the fields this edit touches, so rolling back never undoes a later edit.
      const previous: Partial<Task> = {};
      if (before) for (const key of Object.keys(changes) as (keyof Task)[]) (previous as Record<string, unknown>)[key] = before[key];
      patchTaskInCaches(qc, ws, id, (t) => ({ ...t, ...changes }));
      return { previous };
    },
    onSuccess: ({ task }, { id }) => {
      // Take the server's bookkeeping fields; the rest already shows the edit.
      patchTaskInCaches(qc, ws, id, (t) => ({
        ...t,
        version: task.version,
        updated_at: task.updated_at,
        completed_at: task.completed_at,
        key: task.key,
      }));
    },
    onError: (error, { id }, ctx) => {
      if (error instanceof ApiError && error.status === 409) {
        const current = (error.body as { task?: Task } | null)?.task;
        if (current) patchTaskInCaches(qc, ws, id, () => current);
        toast.warning("Someone else changed this task. Showing the latest version, so try your edit again.");
      } else {
        if (ctx?.previous) patchTaskInCaches(qc, ws, id, (t) => ({ ...t, ...ctx.previous }));
        toast.error("Could not save the change", { description: error instanceof Error ? error.message : undefined });
      }
    },
    onSettled: (_data, error, { id }) => {
      const stale = error instanceof ApiError && error.status === 409;
      // Refetch once the last queued write for this task is done (or at once after a conflict).
      if (stale || qc.isMutating({ mutationKey: UPDATE_KEY }) <= 1) {
        void qc.invalidateQueries({ queryKey: queryKeys.tasks.lists(ws) });
        void qc.invalidateQueries({ queryKey: queryKeys.tasks.detail(ws, id) });
      }
    },
  });
}

/** The part of a patch that maps straight onto Task fields. */
function patchToTaskFields(patch: TaskPatch): Partial<Task> {
  const out: Partial<Task> = {};
  if (patch.title !== undefined) out.title = patch.title;
  if (patch.description_md !== undefined) out.description_md = patch.description_md;
  if (patch.status !== undefined) out.status = patch.status;
  if (patch.priority !== undefined) out.priority = patch.priority;
  if (patch.due_at !== undefined) out.due_at = patch.due_at;
  if (patch.sort_order !== undefined) out.sort_order = patch.sort_order;
  return out;
}

export function useCreateTask() {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();
  return useMutation({
    mutationFn: (input: CreateTaskInput) => createTask(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.tasks.lists(ws) });
    },
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();
  return useMutation({
    mutationFn: (id: string) => deleteTask(id),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: queryKeys.tasks.lists(ws) });
      const snapshot: Snapshot = qc.getQueriesData<TaskListResponse>({ queryKey: queryKeys.tasks.lists(ws) });
      qc.setQueriesData<TaskListResponse>({ queryKey: queryKeys.tasks.lists(ws) }, (old) =>
        old ? { ...old, tasks: old.tasks.filter((t) => t.id !== id) } : old,
      );
      return { snapshot };
    },
    onError: (error, _id, ctx) => {
      ctx?.snapshot.forEach(([key, data]) => qc.setQueryData(key, data));
      toast.error("Could not delete the task", { description: error instanceof Error ? error.message : undefined });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.tasks.lists(ws) });
    },
  });
}

function useDetailInvalidate() {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();
  return (taskId: string) => {
    void qc.invalidateQueries({ queryKey: queryKeys.tasks.detail(ws, taskId) });
    // Counts on the rows change with comments and links.
    void qc.invalidateQueries({ queryKey: queryKeys.tasks.lists(ws) });
  };
}

export function useAddComment(taskId: string) {
  const refresh = useDetailInvalidate();
  return useMutation({
    mutationFn: (body: string) => addTaskComment(taskId, body),
    onSuccess: () => refresh(taskId),
    onError: (e) => toast.error("Could not post the comment", { description: e instanceof Error ? e.message : undefined }),
  });
}

export function useEditComment(taskId: string) {
  const refresh = useDetailInvalidate();
  return useMutation({
    mutationFn: ({ commentId, body }: { commentId: string; body: string }) => editTaskComment(taskId, commentId, body),
    onSuccess: () => refresh(taskId),
    onError: (e) => toast.error("Could not edit the comment", { description: e instanceof Error ? e.message : undefined }),
  });
}

export function useDeleteComment(taskId: string) {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();
  const refresh = useDetailInvalidate();
  const key = queryKeys.tasks.detail(ws, taskId);
  return useMutation({
    mutationFn: (commentId: string) => deleteTaskComment(taskId, commentId),
    onMutate: async (commentId) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<TaskDetailResponse>(key);
      if (previous) qc.setQueryData<TaskDetailResponse>(key, { ...previous, comments: previous.comments.filter((c) => c.id !== commentId) });
      return { previous };
    },
    onError: (e, _id, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      toast.error("Could not delete the comment", { description: e instanceof Error ? e.message : undefined });
    },
    onSettled: () => refresh(taskId),
  });
}

export function useAddLink(taskId: string) {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();
  const refresh = useDetailInvalidate();
  return useMutation({
    mutationFn: (link: { type: string; id: string }) => addTaskLink(taskId, link),
    onSuccess: ({ links }) => {
      qc.setQueryData<TaskDetailResponse>(queryKeys.tasks.detail(ws, taskId), (old) => (old ? { ...old, links } : old));
      refresh(taskId);
    },
    onError: (e) => toast.error("Could not link the record", { description: e instanceof Error ? e.message : undefined }),
  });
}

export function useRemoveLink(taskId: string) {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();
  const refresh = useDetailInvalidate();
  return useMutation({
    mutationFn: (link: { type: string; id: string }) => removeTaskLink(taskId, link),
    onSuccess: ({ links }) => {
      qc.setQueryData<TaskDetailResponse>(queryKeys.tasks.detail(ws, taskId), (old) => (old ? { ...old, links } : old));
      refresh(taskId);
    },
    onError: (e) => toast.error("Could not remove the link", { description: e instanceof Error ? e.message : undefined }),
  });
}

export function useCreateProject() {
  const qc = useQueryClient();
  const { workspaceId: ws } = useWorkspace();
  return useMutation({
    mutationFn: (name: string) => createTaskProject({ name }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.tasks.projects(ws) }),
    onError: (e) => toast.error("Could not create the project", { description: e instanceof Error ? e.message : undefined }),
  });
}

// Field level actions used by rows, cards, menus and the detail panel.

export function useTaskActions() {
  const update = useUpdateTask();
  const { data: members = [] } = useWorkspaceMembers();
  const { mutate } = update;

  return {
    isSaving: update.isPending,
    update: (id: string, patch: TaskPatch, optimistic?: Partial<Task>) => mutate({ id, patch, optimistic }),
    setStatus: (id: string, status: TaskStatus) => mutate({ id, patch: { status } }),
    setPriority: (id: string, priority: TaskPriority) => mutate({ id, patch: { priority } }),
    setAssignee: (id: string, userId: string | null) => {
      const m = userId ? members.find((x) => x.user_id === userId) : null;
      mutate({
        id,
        patch: { assignee_user_id: userId },
        optimistic: { assignee: userId ? { user_id: userId, name: m?.name ?? "Member", avatar_url: m?.avatar_url ?? null } : null },
      });
    },
    setProject: (id: string, project: ProjectRef | null) =>
      mutate({ id, patch: { project_id: project?.id ?? null }, optimistic: { project } }),
    setDue: (id: string, dueAt: string | null) => mutate({ id, patch: { due_at: dueAt } }),
    setTitle: (id: string, title: string) => mutate({ id, patch: { title } }),
    setDescription: (id: string, description_md: string) => mutate({ id, patch: { description_md } }),
  };
}
