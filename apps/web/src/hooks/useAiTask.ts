import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { dismissAiTask, getLatestAiTask, startAiTask, type AiTask, type AiTaskKind } from "@/lib/api/ai-tasks-api";

const POLL_MS = 2000;

/**
 * One AI task kind that keeps running when the page is refreshed. The server runs it; this hook starts it and then asks for the latest task of the
 * kind (every 2 s while it runs), so after a refresh it picks up what is running, or what it found, where the person left it.
 * `onFinished` fires once, only for a task this page watched run to the end (not for a result that was already there when the page opened).
 */
export function useAiTask<R>(kind: AiTaskKind, opts: { onFinished?: (task: AiTask<R>) => void } = {}) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const key = ["ai-task", workspaceId, kind] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getLatestAiTask<R>(kind, signal),
    enabled: !!workspaceId,
    refetchInterval: (query) => (query.state.data?.status === "running" ? POLL_MS : false),
  });
  const task = q.data ?? null;

  const start = useMutation({
    mutationFn: (params?: { force?: boolean }) => startAiTask<R>(kind, params),
    onSuccess: ({ task: t }) => qc.setQueryData(key, t),
    onError: (e: Error) => toast.error(e.message || "Could not start this"),
  });
  const dismiss = useMutation({
    mutationFn: (id: string) => dismissAiTask(id),
    onSuccess: () => qc.setQueryData(key, null),
    onError: (e: Error) => toast.error(e.message || "Could not hide this"),
  });

  // Tell the page when a task it watched running has ended, once.
  const watched = useRef<string | null>(null);
  const onFinished = useRef(opts.onFinished);
  onFinished.current = opts.onFinished;
  useEffect(() => {
    if (!task) return;
    if (task.status === "running") { watched.current = task.id; return; }
    if (watched.current === task.id) { watched.current = null; onFinished.current?.(task); }
  }, [task]);

  return {
    task,
    isRunning: task?.status === "running",
    isLoading: q.isPending && !!workspaceId,
    starting: start.isPending,
    start: (params?: { force?: boolean }) => start.mutate(params),
    dismiss: () => { if (task) dismiss.mutate(task.id); },
  };
}
