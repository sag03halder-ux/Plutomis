/**
 * Small authenticated JSON helper for the TanStack Query based clients.
 * Same conventions as the older wrappers: cookies, base URL from auth-api, and
 * the active workspace id injected as `x-workspace-id`.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";

export class ApiError extends Error {
  readonly status: number;
  /** Machine readable `error.code` from the response, when the server sent one (for example `stale`). */
  readonly code: string | null;
  /** Parsed response body, for callers that need more than the message (a 409 carries the current record). */
  readonly body: unknown;
  constructor(message: string, status: number, code: string | null = null, body: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

/**
 * The text of an error answer, whichever shape the server used: `{ error: "text" }`, `{ error: { code, message } }` (also with `violations[]`, the
 * 400 for a request that failed validation) or `{ message: "text" }`. Never returns an object, so it is safe to render directly.
 */
export function errorTextFromBody(json: unknown, fallback: string): string {
  const body = json as { error?: unknown; message?: unknown } | null | undefined;
  const raw = body?.error;
  const text = typeof raw === "string" ? raw : (raw as { message?: unknown } | null | undefined)?.message;
  if (typeof text === "string" && text) return text;
  return typeof body?.message === "string" && body.message ? body.message : fallback;
}

/** Returns the parsed JSON body. Throws ApiError on a non-2xx status or `success: false`. */
export async function apiJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { method = "GET", body, signal } = options;
  const response = await fetch(`${API_URL}${path}`, {
    method,
    credentials: "include",
    signal,
    headers: {
      // FormData sets its own multipart boundary; everything else is JSON.
      ...(body !== undefined && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...getAuthHeader(),
    },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });

  const json = await response.json().catch(() => null);
  if (!response.ok || json?.success === false) {
    const raw = json?.error;
    const message = errorTextFromBody(json, `Request failed (${response.status})`);
    throw new ApiError(message, response.status, typeof raw?.code === "string" ? raw.code : typeof json?.code === "string" ? json.code : null, json);
  }
  return json as T;
}
