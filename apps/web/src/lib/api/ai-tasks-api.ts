/**
 * AI tasks that keep running when the page is refreshed (api-server routes/ai-tasks, migration 106). The page starts a task and then only asks for
 * the latest one of its kind, so after a refresh it can show what is running and what it found.
 */

import { apiJson } from "./http";

export type AiTaskKind = "playbooks.compile" | "brain.fill";
export type AiTaskStatus = "running" | "done" | "failed";

export interface AiTask<R = unknown> {
  id: string;
  kind: AiTaskKind;
  status: AiTaskStatus;
  /** The step it is on while running (a key the page knows, for example "find_rules"). */
  stage: string | null;
  stages: { stage: string; at: string; detail?: string }[];
  params: { force?: boolean };
  result: R | null;
  error: { code: string | null; message: string; status: number | null } | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

type Ok<T> = { success: true; data: T };
const P = "/api/v1/ai-tasks";

export const startAiTask = <R>(kind: AiTaskKind, params?: { force?: boolean }) =>
  apiJson<Ok<{ task: AiTask<R>; started: boolean }>>(P, { method: "POST", body: { kind, ...(params ? { params } : {}) } }).then((r) => r.data);
export const getLatestAiTask = <R>(kind: AiTaskKind, signal?: AbortSignal) =>
  apiJson<Ok<{ task: AiTask<R> | null }>>(`${P}/latest?kind=${encodeURIComponent(kind)}`, { signal }).then((r) => r.data.task);
export const dismissAiTask = (id: string) => apiJson<Ok<{ dismissed: boolean }>>(`${P}/${encodeURIComponent(id)}/dismiss`, { method: "POST", body: {} }).then((r) => r.data);
