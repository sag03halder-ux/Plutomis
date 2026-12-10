/**
 * API client for Post Templates endpoints.
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

export type PostTemplateType = "default" | "opinion" | "news" | "howto" | "listicle" | "question" | "custom";
export type Tone = "professional" | "casual" | "authoritative" | "friendly" | "humorous";

export interface PostTemplate {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  description: string | null;
  template_type: PostTemplateType;
  template_text: string;
  tone: Tone;
  max_length: number;
  include_hashtags: number; // 0 or 1
  include_emoji: number; // 0 or 1
  default_hashtags: string | null; // JSON array string
  use_count: number;
  avg_engagement: string; // decimal as string from DB
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Internal request helper
// ---------------------------------------------------------------------------

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: { message: string } | null }> {
  try {
    // Separate `headers` from the rest of options so the spread below does not
    // override the Content-Type we set here when callers also pass `options.headers`.
    const { headers: customHeaders, ...restOptions } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...restOptions,
      credentials: "include",
      headers: {
        ...(restOptions.body ? { "Content-Type": "application/json" } : {}),
        ...(customHeaders || {}),
        ...getAuthHeader(),
      },
    });
    const json: ApiResponse<T> = await response.json();
    if (!response.ok || !json.success) {
      return { data: null, error: { message: json.error?.message ?? `HTTP ${response.status}` } };
    }
    return { data: json.data ?? null, error: null };
  } catch (err) {
    return { data: null, error: { message: String(err) } };
  }
}

// ---------------------------------------------------------------------------
// Post Templates API
// ---------------------------------------------------------------------------

export async function listPostTemplates(workspaceId: string): Promise<PostTemplate[]> {
  const { data, error } = await request<PostTemplate[]>("/api/v1/posts/templates/list", {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export interface CreatePostTemplateInput {
  workspace_id: string;
  name: string;
  description?: string;
  template_type?: PostTemplateType;
  template_text: string;
  tone?: Tone;
  max_length?: number;
  include_hashtags?: boolean;
  include_emoji?: boolean;
  default_hashtags?: string[];
}

export async function createPostTemplate(input: CreatePostTemplateInput): Promise<string> {
  const { data, error } = await request<{ id: string }>("/api/v1/posts/templates", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (error) throw new Error(error.message);
  return data!.id;
}

export interface UpdatePostTemplateInput {
  id: string;
  workspace_id: string;
  name?: string;
  description?: string;
  template_type?: PostTemplateType;
  template_text?: string;
  tone?: Tone;
  max_length?: number;
  include_hashtags?: boolean;
  include_emoji?: boolean;
  default_hashtags?: string[];
}

export async function updatePostTemplate(input: UpdatePostTemplateInput): Promise<void> {
  const { error } = await request("/api/v1/posts/templates/update", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (error) throw new Error(error.message);
}

export async function deletePostTemplate(id: string, workspaceId: string): Promise<void> {
  const { error } = await request("/api/v1/posts/templates/delete", {
    method: "POST",
    body: JSON.stringify({ id, workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
}
