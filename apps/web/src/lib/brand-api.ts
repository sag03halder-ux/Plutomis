/**
 * API client for brand configuration (Phase 5: custom-domain aware)
 */

import { API_URL } from "./auth-api";
import { getAuthHeader } from "./api/api-context";

export interface BrandConfig {
  id: string;
  app_name: string | null;
  logo_id: string | null;
  favicon_id: string | null;
  primary_color: string | null;
  accent_color: string | null;
  auth_logo_id: string | null;
  auth_abstract_id: string | null;
  terms_url: string | null;
  privacy_url: string | null;
  custom_domain: string | null;
  domain_ssl_status: string | null;
  from_email: string | null;
  from_name: string | null;
  smtp_host: string | null;
  smtp_port: string | null;
  smtp_secure: string | null;
  smtp_user: string | null;
  smtp_pass: string | null;
}

export interface CustomDomainInstructions {
  current_domain: string | null;
  current_status: string | null;
  instructions: {
    cname: { type: string; host: string; value: string; note: string };
    txt:   { type: string; host: string; value: string; note: string };
  };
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
    const { headers: optionHeaders, ...restOptions } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...restOptions,
      credentials: "include",
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(optionHeaders || {}),
        ...getAuthHeader(),
      },
    });

    const body: ApiResponse<T> = await response.json();

    if (!response.ok || !body.success) {
      return {
        data: null,
        error: { message: body.error?.message || "Request failed" },
      };
    }

    return { data: body.data ?? null, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error" },
    };
  }
}

export const brandApi = {
  get: () => request<BrandConfig>("/api/v1/brand", { method: "GET" }),

  /** Owner/admin only: the org's mail settings (the password is never returned, only whether one is set). */
  mailSettings: (organization_id?: string) =>
    request<{
      from_email: string | null;
      from_name: string | null;
      smtp_host: string | null;
      smtp_port: string | null;
      smtp_secure: string | null;
      smtp_user: string | null;
      smtp_pass_set: boolean;
    }>(
      `/api/v1/brand/settings${organization_id ? `?organization_id=${encodeURIComponent(organization_id)}` : ""}`,
      { method: "GET" },
    ),

  update: (data: Partial<BrandConfig> & { organization_id?: string }) =>
    request<BrandConfig>("/api/v1/brand", {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  customDomainInstructions: (organization_id?: string) =>
    request<CustomDomainInstructions>(
      `/api/v1/brand/custom-domain-instructions${
        organization_id ? `?organization_id=${encodeURIComponent(organization_id)}` : ""
      }`,
      { method: "GET" },
    ),

  verifyCustomDomain: (organization_id: string, custom_domain: string) =>
    request<{ message: string; domain: string; status: string }>(
      "/api/v1/brand/verify-domain",
      {
        method: "POST",
        body: JSON.stringify({ organization_id, custom_domain }),
      },
    ),

  /**
   * Upload a brand asset (logo, favicon, etc.) to R2.
   * Returns the R2 object key, which we store in organizations.logo_id / .favicon_id.
   */
  uploadAsset: async (
    file: File,
    bucketId = "brand"
  ): Promise<{ data: { $id: string; url: string; bucketId: string } | null; error: { message: string } | null }> => {
    try {
      const response = await fetch(`${API_URL}/api/v1/storage/${bucketId}/upload`, {
        method: "POST",
        credentials: "include",
        // Don't set Content-Type — let the browser set it from the FormData boundary
        body: file,
      });
      const body = await response.json();
      if (!response.ok || !body.success) {
        return { data: null, error: { message: body?.error?.message || "Upload failed" } };
      }
      return { data: body.data, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err?.message || "Network error" } };
    }
  },
};

/**
 * Build a public URL for a brand asset stored in R2.
 * Uses the api-server's storage view endpoint, which redirects to the R2 public URL.
 */
export function buildAssetUrl(fileId: string, bucketId = "brand"): string {
  return `${API_URL}/api/v1/storage/${bucketId}/files/${encodeURIComponent(fileId)}/view`;
}
