/**
 * API client for the auth backend.
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

// When VITE_API_URL is empty string → use relative URLs (goes through nginx proxy)
// When set to a full URL → call that URL directly
const rawUrl = import.meta.env.VITE_API_URL;
const API_URL = rawUrl === "" ? "" : (rawUrl || "http://localhost:4000");

// Auto-inject x-workspace-id when WorkspaceContext is set so the api-server's
// verifyWorkspaceAccess guard never 400s. The auth wrapper is intentionally kept
// out of the workspace-aware wrappers — auth endpoints are anonymous, but
// OTHER routes that live in this file (e.g. /me, workspace bootstrap) DO need
// the header set once a workspace exists.
import { getAuthHeader } from "./api/api-context";
import { fetchMe } from "./me-cache";
import type { DetectedLocation } from "./location-detector";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string;
  emailVerified?: boolean;
  /** when the account was made (GET /me sends it) */
  created_at?: string | null;
  country?: string | null;
  payment_provider_hint?: "stripe" | "razorpay";
  role?: string;
  organization_role?: "owner" | "admin" | "member" | null;
  active_organization_id?: string | null;
  organizations?: Array<{ id: string; name: string; slug: string; role: string }>;
}

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: { message: string } | null }> {
  try {
    // Same `...options` clobbering fix as the other wrappers; the auth endpoint
    // surfaces don't currently call workspace routes, but anything that does
    // (e.g. /me, /workspaces) needs the workspace header.
    const { headers: optionHeaders, ...restOptions } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...restOptions,
      credentials: "include", // send cookies
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(optionHeaders || {}),
        ...getAuthHeader(),
      },
    });

    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      try {
        const errBody: ApiResponse<T> = await response.json();
        if (errBody?.error?.message) message = errBody.error.message;
      } catch {
        // body wasn't JSON — use status-based message
        if (response.status === 400) message = "Invalid request body";
        else if (response.status === 401) message = "Invalid email or password";
        else if (response.status === 429) message = "Too many requests. Please wait a moment";
        else if (response.status === 500) message = "Server error. Please try again later";
      }
      return { data: null, error: { message } };
    }

    const body: ApiResponse<T> = await response.json();
    if (!body.success) {
      return {
        data: null,
        error: { message: body.error?.message || "Request failed" },
      };
    }

    return { data: body.data ?? null, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error. Check your connection" },
    };
  }
}

export const authApi = {
  signup: (email: string, password: string, name: string) =>
    request<{ token: string; user: AuthUser }>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email, password, name }),
    }),

  signin: (email: string, password: string) =>
    request<{ token: string; user: AuthUser }>("/api/auth/signin", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  googleSignIn: (idToken: string) =>
    request<{ token: string; user: AuthUser }>("/api/auth/google", {
      method: "POST",
      body: JSON.stringify({ idToken }),
    }),

  // /api/v1/me returns { success, data: AuthUser, tenant: {...} }.
  // request<T> already unwraps `body.data` so we get AuthUser directly.
  me: async (opts: { force?: boolean } = {}): Promise<{ data: AuthUser | null; error: { message: string } | null }> => {
    try {
      const body = await fetchMe(opts);
      if (body?.success === false || !body?.data) return { data: null, error: { message: body?.error?.message || "Request failed" } };
      return { data: body.data as AuthUser, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err?.message || "Network error. Check your connection" } };
    }
  },

  // Write-once: the server only stores the first detected location.
  saveLocation: (location: DetectedLocation) =>
    request<{ stored: boolean; country: string | null; payment_provider_hint?: "razorpay" | "stripe" }>("/api/v1/me/location", {
      method: "POST",
      body: JSON.stringify(location),
    }),

  recordOrganicSignup: (touch: { landing: string; seenAt: number }) =>
    request<void>("/api/v1/me/organic-signup-attribution", {
      method: "POST",
      body: JSON.stringify(touch),
    }),

  signout: () =>
    request<void>("/api/auth/signout", { method: "POST" }),
};

export { API_URL };