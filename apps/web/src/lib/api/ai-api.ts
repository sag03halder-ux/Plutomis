/**
 * ai-api: typed wrapper for the AI endpoints the Posts UI uses.
 *
 *   - GET  /api/v1/ai/post-options  the post types the skills define (hook formulas
 *                                   F1-F20, goals, lengths, founder angles). The
 *                                   agent reads the same list.
 *   - POST /api/v1/ai/draft-post    "Draft with AI": the same engine the agent and
 *                                   "Create post" use (post-writer skill + the chosen
 *                                   formula's own section + Brand Voice + a fact audit).
 *   - POST /api/v1/ai/generate      edit actions (Rewrite, Shorten, Expand, Humanize...)
 *                                   with skill rules added server-side.
 *
 * The old brief-then-post pipeline was removed: its brief step asked the model to
 * invent concrete details, which the new engine forbids.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";

async function request<T>(path: string, init: RequestInit): Promise<{ data: T | null; error: { message: string } | null }> {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        // x-workspace-id is required by api-server's verifyWorkspaceAccess
        // guard. getAuthHeader() returns {} when no workspace is active,
        // which 400s — same behavior as trends-api/feed-api.
        ...getAuthHeader(),
        ...(init.headers ?? {}),
      },
      credentials: "include",
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      // API error shapes vary: `{ error: { code, message } }` (most routes)
      // or `{ error: "string" }` (Fastify validation). Normalize to a string.
      const errField = (json as any)?.error;
      const message =
        typeof errField === "string"
          ? errField
          : errField?.message ?? `${res.status} ${res.statusText}`;
      return { data: null, error: { message } };
    }
    return { data: (json?.data ?? json) as T, error: null };
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : "Network error" } };
  }
}

export interface GenerateTextInput {
  prompt: string;
  system?: string;
  max_tokens?: number;
  temperature?: number;
}

export interface EditTextInput extends GenerateTextInput {
  /** Which writing rules the server adds from the skill files. */
  skills?: "post" | "edit" | "humanize";
}

export interface GenerateTextResponse {
  text: string;
  generatedText: string;
  model: string;
  warning?: string;
}

export interface PostFormulaOption {
  code: string;
  name: string;
  reference: string;
  best_for: string;
  goals: string[];
  caveat: string;
}

export interface PostOptions {
  formulas: PostFormulaOption[];
  goals: { value: string; formulas: string[] }[];
  lengths: { value: "short" | "medium" | "long"; label: string; chars: [number, number] }[];
  angles: { code: string; name: string; tension: string; goal: string }[];
}

export interface DraftPostInput {
  topic: string;
  formula_code?: string;
  goal?: string;
  length?: "short" | "medium" | "long";
  angle_code?: string;
  tone?: string;
}

export interface DraftPostResult {
  content: string;
  formula: { code: string; name: string } | null;
  /** Placeholders the writer left because it was not given the fact. */
  needs_input: string[];
  /** Numbers in the post that are not in the material you gave. */
  unverified_numbers: string[];
  /** The post sticks to the facts given, so it is shorter than the length asked for. */
  short_on_material: boolean;
  model: string;
}

/**
 * Edit actions in the Compose dialog (Rewrite, Shorten, Expand, Humanize...).
 * Uses /ai/generate, which honours the system prompt. These used to call
 * /ai/generate-text, which ignores `system` and forces a casual rephrase that
 * is never longer than the input, so Expand and Add a stat could not work.
 */
async function editText(input: EditTextInput): ReturnType<typeof request<GenerateTextResponse>> {
  const res = await request<GenerateTextResponse>("/api/v1/ai/generate", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (res.data) {
    const raw = res.data.text ?? res.data.generatedText ?? "";
    const text = raw
      .trim()
      .replace(/^(here(?:'s| is) (?:the |a |your )?[a-z ]{0,40}[:.]\s*\n?)/i, "")
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    res.data = { ...res.data, text, generatedText: text };
  }
  return res;
}

export const aiApi = {
  editText,
  postOptions: () => request<PostOptions>("/api/v1/ai/post-options", { method: "GET" }),
  draftPost: (input: DraftPostInput) =>
    request<DraftPostResult>("/api/v1/ai/draft-post", { method: "POST", body: JSON.stringify(input) }),
  generateText: (input: GenerateTextInput) =>
    request<GenerateTextResponse>("/api/v1/ai/generate-text", {
      method: "POST",
      body: JSON.stringify(input),
    }),
};
