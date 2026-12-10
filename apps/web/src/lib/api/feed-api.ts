/**
 * API client for feed automation (scheduled posts & feed settings)
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";

/**
 * ScheduledPost as returned by the backend formatScheduledPostForLegacy.
 * Uses snake_case keys matching the legacy Appwrite DB schema.
 */
export interface ScheduledPostApiResponse {
  id: string;
  $id: string;
  workspace_id: string | null;
  linkedin_account_id: string | null;
  user_id: string | null;
  text: string | null;
  external_link: string | null;
  scheduled_time: string | null;
  timezone: string;
  status: string;
  published_at: string | null;
  unipile_post_id: string | null;
  error_message: string | null;
  attachments: string | null;
  created_at: string | null;
  updated_at: string | null;
  $createdAt: string | null;
  $updatedAt: string | null;
}

/**
 * FeedAutomationSetting as returned by formatFeedAutomationSettingsForLegacy.
 * Uses snake_case keys matching the legacy Appwrite DB schema.
 */
export interface FeedAutomationSettingApiResponse {
  id: string;
  $id: string;
  workspace_id: string | null;
  keywords: string | string[] | null;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
  $createdAt: string | null;
  $updatedAt: string | null;
  linkedin_account_id: string | null;
  min_likes: number;
  max_likes: number | null;
  min_comments: number;
  max_comments: number | null;
  daily_interaction_limit: number;
  interactions_today: number;
  last_run_date: string | null;
  schedule_timezone: string;
  working_hours: string | null;
  ai_prompt: string | null;
  /** start each comment with a LinkedIn mention of the post's author (opt-in) */
  tag_author?: boolean;
  commented_posts: string | null;
  lead_sheet_id: string;
}

interface PostEngagersResponse {
  success: boolean;
  data: {
    items: unknown[];
    total: number;
  };
  post_url: string;
  cursor?: string;
}

interface ImportEngagersResponse {
  success: boolean;
  imported: number;
  post_url: string;
  workspace_id: string;
}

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

    const body = await response.json();

    if (!response.ok || !body.success) {
      return {
        data: null,
        error: { message: body.error?.message || body.error || "Request failed" },
      };
    }

    return { data: body.data ?? body ?? null, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error" },
    };
  }
}

/**
 * Upload one post image to the "post-attachments" bucket (the one the publish job reads) and return its
 * file id. Multipart, with a unique prefix: the server uses the filename as the object key, so two people
 * uploading "photo.jpg" would otherwise overwrite each other.
 */
export const POST_ATTACHMENT_BUCKET = "post-attachments";
export async function uploadPostImage(
  file: File,
  workspaceId: string,
): Promise<{ id: string | null; error: { message: string } | null }> {
  try {
    const safeName = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80);
    const key = `${crypto.randomUUID()}-${safeName}`;
    const form = new FormData();
    form.append("file", file, key);
    const response = await fetch(`${API_URL}/api/v1/storage/${POST_ATTACHMENT_BUCKET}/upload`, {
      method: "POST",
      credentials: "include",
      // No Content-Type: the browser adds the multipart boundary.
      headers: { "x-workspace-id": workspaceId, ...getAuthHeader() },
      body: form,
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.success) {
      const raw = body?.error;
      return { id: null, error: { message: (typeof raw === "string" ? raw : raw?.message) || `Upload failed (${response.status})` } };
    }
    return { id: body.data?.$id ?? key, error: null };
  } catch (err: any) {
    return { id: null, error: { message: err?.message || "Network error" } };
  }
}

/** What the server takes for one post image (api-server/src/lib/post-images.ts). */
export const POST_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const MAX_POST_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_POST_IMAGES = 9;

/** The URL a post image shows from: the storage download route, which checks the workspace owns it, then redirects to R2. */
export const postImageUrl = (fileId: string, workspaceId: string) =>
  `${API_URL}/api/v1/storage/${POST_ATTACHMENT_BUCKET}/files/${encodeURIComponent(fileId)}/download?workspace_id=${encodeURIComponent(workspaceId)}`;

function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}

/**
 * Upload one post image to R2 through POST /api/v1/posts/images, the route the MCP connector uses too.
 * The server checks the bytes are a real png, jpeg, gif or webp of at most 8 MB and names the file itself,
 * so two uploads never collide. Returns the file id that schedule/update take in attachment_file_ids.
 */
export async function uploadPostImageJson(
  file: File,
  workspaceId: string,
): Promise<{ id: string | null; error: { message: string } | null }> {
  try {
    const data_base64 = await fileToBase64(file);
    const { data, error } = await request<{ file_id: string }>("/api/v1/posts/images", {
      method: "POST",
      headers: { "x-workspace-id": workspaceId },
      body: JSON.stringify({ data_base64, content_type: file.type, filename: file.name.slice(0, 120) }),
    });
    if (error || !data?.file_id) return { id: null, error: error ?? { message: "Upload failed" } };
    return { id: data.file_id, error: null };
  } catch (err: any) {
    return { id: null, error: { message: err?.message || "Could not read the file" } };
  }
}

export const feedApi = {
  // ============ SCHEDULED POSTS ============

  /**
   * POST /api/v1/posts/schedule
   * Schedule a new LinkedIn post
   */
  schedulePost: (data: {
    workspace_id?: string;
    linkedin_account_id: string;
    text?: string;
    text_content?: string;
    media_urls?: string[];
    attachment_file_ids?: string[];
    scheduled_at?: string;
    scheduled_time?: string;
    external_link?: string;
    status?: "scheduled" | "draft";
    timezone?: string;
  }) =>
    request<ScheduledPostApiResponse>("/api/v1/posts/schedule", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/posts/scheduled
   * List scheduled posts
   */
  listScheduledPosts: (data: {
    workspace_id: string;
    linkedin_account_id?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) =>
    request<{
      success: boolean;
      posts: ScheduledPostApiResponse[];
      total: number;
      limit: number;
      offset: number;
    }>("/api/v1/posts/scheduled", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/posts/update
   * Update a scheduled post
   */
  updatePost: (data: {
    post_id: string;
    linkedin_account_id?: string;
    text?: string;
    text_content?: string;
    scheduled_at?: string;
    scheduled_time?: string;
    timezone?: string;
    external_link?: string;
    attachment_file_ids?: string[];
    status?: "scheduled" | "cancelled" | "published" | "draft";
  }) =>
    request<{
      success: boolean;
      data?: ScheduledPostApiResponse;
    }>("/api/v1/posts/update", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/posts/cancel
   * Cancel a scheduled post
   */
  cancelPost: (postId: string) =>
    request<{
      success: boolean;
      cancelled: boolean;
      post_id: string;
    }>("/api/v1/posts/cancel", {
      method: "POST",
      body: JSON.stringify({ post_id: postId }),
    }),

  // ============ POST ENGAGEMENT ============

  /**
   * POST /api/v1/posts/comment
   * Comment on a LinkedIn post
   */
  commentOnPost: (data: {
    post_url: string;
    account_id: string;
    text: string;
    comment_id?: string;
    lead_id?: string;
  }) =>
    request<{
      success: boolean;
      commented: boolean;
      post_url: string;
      comment_text: string;
    }>("/api/v1/posts/comment", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/posts/react-to-post
   * React to a LinkedIn post
   */
  reactToPost: (data: {
    post_url: string;
    account_id: string;
    reaction_type?: "like" | "celebrate" | "insightful" | "curious";
  }) =>
    request<{
      success: boolean;
      reacted?: boolean;
    }>("/api/v1/posts/react-to-post", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/posts/engagers
   * Get list of people who engaged with a post
   */
  getPostEngagers: (data: {
    post_url: string;
    account_id: string;
    limit?: number;
    workspace_id?: string;
  }) => {
    const { workspace_id, ...bodyData } = data;
    return request<PostEngagersResponse>("/api/v1/posts/engagers", {
      method: "POST",
      body: JSON.stringify(bodyData),
      headers: workspace_id ? { "x-workspace-id": workspace_id } : {},
    });
  },

  /**
   * POST /api/v1/posts/auto-import-engagers
   * Auto-import people who engaged with a post as leads
   */
  autoImportEngagers: (data: {
    post_url: string;
    account_id: string;
    workspace_id: string;
    campaign_id?: string;
  }) =>
    request<ImportEngagersResponse>("/api/v1/posts/auto-import-engagers", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // ============ FEED AUTOMATION SETTINGS ============

  /**
   * GET /api/v1/feed-automation-settings
   * Get all feed automation settings for workspace
   */
  listSettings: (workspaceId: string) =>
    request<FeedAutomationSettingApiResponse[]>(
      `/api/v1/feed-automation-settings?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: "GET" }
    ),

  /**
   * GET /api/v1/feed-automation-settings/:id
   * Get single feed automation settings
   */
  getSettings: (id: string, workspaceId: string) =>
    request<FeedAutomationSettingApiResponse>(
      `/api/v1/feed-automation-settings/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: "GET" }
    ),

  /**
   * POST /api/v1/feed-automation-settings
   * Create feed automation settings
   */
  createSettings: (data: {
    workspace_id?: string;
    linkedin_account_id: string;
    is_active?: boolean;
    keywords?: string[];
    min_likes?: number;
    max_likes?: number;
    min_comments?: number;
    max_comments?: number;
    daily_interaction_limit?: number;
    schedule_timezone?: string;
    working_hours?: Record<string, unknown>;
    ai_prompt?: string;
    lead_sheet_id?: string | null;
  }) =>
    request<FeedAutomationSettingApiResponse>("/api/v1/feed-automation-settings", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * PUT /api/v1/feed-automation-settings/:id
   * Update feed automation settings
   */
  updateSettings: (
    id: string,
    data: {
      workspace_id?: string;
      is_active?: boolean;
      linkedin_account_id?: string;
      keywords?: string[];
      min_likes?: number;
      max_likes?: number;
      min_comments?: number;
      max_comments?: number;
      daily_interaction_limit?: number;
      schedule_timezone?: string;
      working_hours?: Record<string, unknown>;
      ai_prompt?: string;
      /** null clears the lead sheet (the server accepts it); leaving it out keeps what is stored. */
      lead_sheet_id?: string | null;
    }
  ) =>
    request<FeedAutomationSettingApiResponse>(
      `/api/v1/feed-automation-settings/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        body: JSON.stringify(data),
      }
    ),

  // ============ FEED OPERATIONS ============

  /**
   * POST /api/v1/feed/run-automation
   * Run feed automation for a workspace
   */
  runAutomation: (data: {
    workspace_id: string;
    account_id: string;
  }) =>
    request<{
      success: boolean;
      processed?: number;
      interacted?: number;
    }>("/api/v1/feed/run-automation", {
      method: "POST",
      body: JSON.stringify(data),
    }),
};

export type {
  PostEngagersResponse,
  ImportEngagersResponse,
};
