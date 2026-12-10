/**
 * API client for lead sheets and leads
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import type {
  LeadSheet,
  Lead,
  CreateLeadSheetRequest,
} from "@plutomis/shared-types";

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

interface LeadsListResponse {
  data: Lead[];
  total: number;
}

interface LeadSheetWithLeads extends LeadSheet {
  leads?: Lead[];
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: { message: string; isRateLimited?: boolean } | null }> {
  try {
    // Extract primitive-ish fields explicitly so we never let `...options` clobber
    // the carefully-merged `headers` or the default `credentials: "include"`.
    const { method, body, headers: optionHeaders, credentials, ...restOptions } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...restOptions,
      method: method ?? (body ? "POST" : "GET"),
      body,
      credentials: credentials ?? "include",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(optionHeaders || {}),
        ...getAuthHeader(),
      },
    });

    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      let isRateLimited = false;
      try {
        const errBody: ApiResponse<T> = await response.json();
        // The server answers errors as { error: { message } }, { error: "text" } or { message: "text" };
        // only the first was read, so people saw "Request failed (500)" instead of the real reason.
        const rawError = errBody?.error as unknown;
        if (typeof rawError === "string" && rawError) message = rawError;
        else if ((rawError as { message?: string } | undefined)?.message) message = (rawError as { message: string }).message;
        else {
          const topLevel = (errBody as unknown as { message?: unknown })?.message;
          if (typeof topLevel === "string" && topLevel) message = topLevel;
        }
        if (errBody?.error?.code === "rate_limited") isRateLimited = true;
      } catch {
        if (response.status === 429) message = "Too many requests. Please wait a moment";
        else if (response.status === 400) message = "Invalid request";
        else if (response.status === 401) message = "Session expired. Please sign in again";
        else if (response.status === 403) message = "Access denied";
        else if (response.status === 404) message = "Not found";
        else if (response.status >= 500) message = "Server error. Please try again later";
      }
      return { data: null, error: { message, isRateLimited } };
    }

    const responseBody: ApiResponse<T> = await response.json();
    if (responseBody.success === false) {
      // Some endpoints send `error` as a plain string rather than { message }.
      const rawError = responseBody.error as unknown;
      const message =
        typeof rawError === "string" ? rawError : (rawError as { message?: string } | undefined)?.message;
      return {
        data: null,
        error: { message: message || "Request failed" },
      };
    }

    // Response without a { success, data } wrapper (e.g. search endpoints return
    // { items, paging } directly): pass through the whole body as data.
    return { data: (responseBody.data ?? (responseBody as unknown as T)) as T, error: null };
  }
  catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error. Check your connection" },
    };
  }
}

export const leadsApi = {
  // ============ LEAD SHEETS ============

  /**
   * GET /api/v1/lead-sheets
   * List all lead sheets in the workspace
   */
  listLeadSheets: (workspaceId: string) =>
    request<LeadSheet[]>(`/api/v1/lead-sheets?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "GET",
    }),

  /**
   * GET /api/v1/lead-sheets/:id
   * Get single lead sheet with all details
   */
  /** PATCH /api/v1/leads/:id — save the user's notes on a lead. */
  updateLeadNotes: (id: string, notes: string, workspaceId: string) =>
    request<{ id: string; notes: string }>(`/api/v1/leads/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ notes }),
      headers: { "x-workspace-id": workspaceId },
    }),

  getLeadSheet: (id: string, workspaceId: string) =>
    request<LeadSheet>(`/api/v1/lead-sheets/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "GET",
    }),

  /**
   * POST /api/v1/lead-sheets
   * Create a new lead sheet
   */
  createLeadSheet: (data: CreateLeadSheetRequest & { workspace_id?: string }) => {
    // Send workspace_id as BOTH the `x-workspace-id` header AND in the JSON body so
    // the api-server's `verifyWorkspaceAccess` guard can resolve from either source.
    // Some proxies/CDNs strip non-standard request headers, and the request helper
    // below has a known `...options` quirk that can clobber the merged headers —
    // having it in the body makes the request robust regardless.
    return request<LeadSheet>("/api/v1/lead-sheets", {
      method: "POST",
      body: JSON.stringify(data),
      headers: data.workspace_id ? { "x-workspace-id": data.workspace_id } : {},
    });
  },

  /**
   * PUT /api/v1/lead-sheets/:id
   * Update lead sheet details
   */
  updateLeadSheet: (id: string, data: Partial<LeadSheet> & { workspace_id?: string }) => {
    const { workspace_id, ...bodyData } = (data as unknown) as { workspace_id?: string } & Record<string, unknown>;
    return request<LeadSheet>(`/api/v1/lead-sheets/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(bodyData),
      headers: workspace_id ? { "x-workspace-id": workspace_id } : {},
    });
  },

  /**
   * POST /api/v1/lead-sheets/:id/daily-leads/run
   * Runs the daily ICP leads funnel for a sheet now. A dry run only shows the leads it would add. Can take a minute or two.
   */
  runDailyLeads: (id: string, workspaceId: string, dryRun: boolean) =>
    request<Record<string, any>>(`/api/v1/lead-sheets/${encodeURIComponent(id)}/daily-leads/run`, {
      method: "POST",
      body: JSON.stringify({ dry_run: dryRun }),
      headers: { "x-workspace-id": workspaceId },
    }),

  /** GET /api/v1/lead-sheets/daily-leads-status: is the Daily ICP leads feature switched on. */
  dailyLeadsStatus: (workspaceId: string) =>
    request<{ enabled: boolean; search_evidence: boolean }>("/api/v1/lead-sheets/daily-leads-status", {
      method: "GET",
      headers: { "x-workspace-id": workspaceId },
    }),

  /** POST /api/v1/lead-sheets/icp-suggestion: job titles, decision makers, industries and size from a description of what the user sells. */
  suggestIcp: (description: string, workspaceId: string) =>
    request<Record<string, unknown>>("/api/v1/lead-sheets/icp-suggestion", {
      method: "POST",
      body: JSON.stringify({ description }),
      headers: { "x-workspace-id": workspaceId },
    }),

  /** GET /api/v1/job-roles/suggest: role names that match what is being typed (the shared list, and this workspace's own pending suggestions). */
  suggestJobRoles: (q: string, workspaceId: string) =>
    request<Array<{ title: string; job_family: string | null; status: "approved" | "pending" }>>(`/api/v1/job-roles/suggest?q=${encodeURIComponent(q)}&limit=6`, {
      method: "GET",
      headers: { "x-workspace-id": workspaceId },
    }),

  /** GET /api/v1/lead-sheets/:id/icp-insights: what the contacted leads say about which sizes and industries work. */
  icpInsights: (id: string, workspaceId: string) =>
    request<{ enough: boolean; contacted: number; accepted: number; overall: number | null; insights: Array<{ kind: string; group: string; verdict: "better" | "worse"; text: string }> }>(
      `/api/v1/lead-sheets/${encodeURIComponent(id)}/icp-insights`,
      { method: "GET", headers: { "x-workspace-id": workspaceId } },
    ),

  /**
   * DELETE /api/v1/lead-sheets/:id
   * Delete a lead sheet (fails if campaigns are using it)
   */
  deleteLeadSheet: (id: string, workspaceId: string) =>
    request<{ message: string }>(
      `/api/v1/lead-sheets/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`,
      {
        method: "DELETE",
      }
    ),

  /**
   * DELETE /api/v1/lead-sheets/:id/cascade
   * Delete lead sheet with all associated leads
   */
  deleteLeadSheetCascade: (id: string, workspaceId: string) =>
    request<{ message: string; lead_sheet_id: string; lead_count: number }>(
      `/api/v1/lead-sheets/${encodeURIComponent(id)}/cascade?workspace_id=${encodeURIComponent(workspaceId)}`,
      {
        method: "DELETE",
      }
    ),

  // ============ LEADS ============

  /**
   * GET /api/v1/leads
   * List leads with optional filters
   */
  list: (params: {
    workspaceId: string;
    leadSheetId?: string;
    campaignId?: string;
    status?: string;
    profileId?: string;
    limit?: number;
    offset?: number;
    orderBy?: string;
  }) => {
    const searchParams = new URLSearchParams();
    searchParams.set("workspace_id", params.workspaceId);
    if (params.leadSheetId) searchParams.set("lead_sheet_id", params.leadSheetId);
    if (params.campaignId) searchParams.set("campaign_id", params.campaignId);
    if (params.status) searchParams.set("status", params.status);
    if (params.profileId) searchParams.set("profile_id", params.profileId);
    if (params.limit) searchParams.set("limit", String(params.limit));
    if (params.offset) searchParams.set("offset", String(params.offset));
    if (params.orderBy) searchParams.set("orderBy", params.orderBy);

    return request<LeadsListResponse>(`/api/v1/leads?${searchParams.toString()}`, {
      method: "GET",
    });
  },

  /**
   * GET /api/v1/leads — one page of leads WITH the server's total and per-status counts.
   *
   * `list()` above unwraps `{ data: [...] }` and so drops `total`; a pager built on it can only
   * ever see the length of the current page (that is why a 36-lead campaign read "25 of 25").
   */
  listPage: async (params: {
    workspaceId: string;
    leadSheetId?: string;
    campaignId?: string;
    /** one status, a comma-separated list, or "all" / undefined for no filter */
    status?: string;
    /** matches name, headline or company */
    search?: string;
    /** progression | score | name | recent (or a legacy key such as "-$createdAt") */
    orderBy?: string;
    limit?: number;
    offset?: number;
    /** Per-status counts: only the FIRST page needs them (they were recomputed with every scroll). Default false. */
    includeCounts?: boolean;
    /** Full lead record (experience, skills, education...). Lists do not need it; default false. */
    fullRecords?: boolean;
  }): Promise<{
    data: { leads: Lead[]; total: number; statusCounts: Record<string, number> } | null;
    error: { message: string; isRateLimited?: boolean } | null;
  }> => {
    const searchParams = new URLSearchParams();
    searchParams.set("workspace_id", params.workspaceId);
    if (params.leadSheetId) searchParams.set("lead_sheet_id", params.leadSheetId);
    if (params.campaignId) searchParams.set("campaign_id", params.campaignId);
    if (params.status && params.status !== "all") searchParams.set("status", params.status);
    if (params.search?.trim()) searchParams.set("q", params.search.trim());
    if (params.limit) searchParams.set("limit", String(params.limit));
    if (params.offset) searchParams.set("offset", String(params.offset));
    if (params.orderBy) searchParams.set("orderBy", params.orderBy);
    if (params.includeCounts) searchParams.set("include_counts", "1");
    // Lists get only the columns they show: the full records made a page of 50 leads 200-330 KB.
    if (!params.fullRecords) searchParams.set("view", "list");
    try {
      const response = await fetch(`${API_URL}/api/v1/leads?${searchParams.toString()}`, {
        method: "GET",
        credentials: "include",
        headers: { ...getAuthHeader() },
      });
      const body = (await response.json().catch(() => null)) as
        | { success?: boolean; data?: Lead[]; total?: number; status_counts?: Record<string, number>; error?: unknown }
        | null;
      if (!response.ok || !body || body.success === false) {
        const raw = body?.error as unknown;
        const message =
          typeof raw === "string" ? raw : (raw as { message?: string } | undefined)?.message;
        return {
          data: null,
          error: {
            message: message || (response.status === 429 ? "Too many requests. Please wait a moment" : `Could not load leads (${response.status})`),
            isRateLimited: response.status === 429,
          },
        };
      }
      const leads = Array.isArray(body.data) ? body.data : [];
      return {
        data: {
          leads,
          // fall back to what we hold only if an older server omitted the total
          total: typeof body.total === "number" ? body.total : leads.length,
          statusCounts: body.status_counts ?? {},
        },
        error: null,
      };
    } catch (err: any) {
      return { data: null, error: { message: err?.message || "Network error. Check your connection" } };
    }
  },

  /**
   * GET /api/v1/leads/:id
   * Get single lead details
   */
  get: (id: string, workspaceId: string) =>
    request<Lead>(`/api/v1/leads/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "GET",
    }),

  /** GET /api/v1/leads/:id/score-details: score, sub-scores, intent, win probability and recommendations. */
  getScoreDetails: (id: string, workspaceId: string) =>
    request<Record<string, any>>(`/api/v1/leads/${encodeURIComponent(id)}/score-details`, {
      method: "GET",
      headers: { "x-workspace-id": workspaceId },
    }),

  /**
   * POST /api/v1/leads/analyze-profile
   * Analyze a lead's profile using AI
   */
  analyzeProfile: (data: {
    lead_id: string;
    workspace_id?: string;
    force_refresh?: boolean;
  }) =>
    request<{
      success: boolean;
      analysis?: Record<string, unknown>;
      reason?: string;
    }>("/api/v1/leads/analyze-profile", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/view-profile
   * View a lead's LinkedIn profile
   */
  viewProfile: (data: {
    lead_id: string;
    profile_id: string;
    account_id: string;
    campaign_id?: string;
    post_connection_view?: boolean;
  }) =>
    request<{
      success: boolean;
      skipped?: boolean;
      error?: string;
    }>("/api/v1/leads/view-profile", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/send-connection
   * Send a connection request to a lead
   */
  sendConnection: (data: {
    lead_id: string;
    profile_id: string;
    account_id: string;
    message?: string;
  }) =>
    request<{
      success: boolean;
      skipped?: boolean;
      error?: string;
    }>("/api/v1/leads/send-connection", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/check-connection
   * Check connection status with a lead
   */
  checkConnection: (data: {
    profile_id: string;
    account_id: string;
    lead_id?: string;
  }) =>
    request<{
      connected: boolean;
      pending: boolean;
    }>("/api/v1/leads/check-connection", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/send-followup
   * Send a follow-up message to a lead
   */
  sendFollowup: (data: {
    lead_id: string;
    account_id: string;
    message: string;
    message_index?: number;
    campaign_id?: string;
  }) =>
    request<{
      success: boolean;
      skipped?: boolean;
      error?: string;
    }>("/api/v1/leads/send-followup", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/accept-invitation
   * Accept or decline a connection invitation
   */
  acceptInvitation: (data: {
    lead_id: string;
    action: "accept" | "decline";
    campaign_id?: string;
  }) =>
    request<{
      success: boolean;
      error?: string;
    }>("/api/v1/leads/accept-invitation", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/endorse
   * Endorse a skill for a lead
   */
  endorse: (data: {
    lead_id?: string;
    profile_id?: string;
    account_id?: string;
    skill_name?: string;
  }) =>
    request<{
      success: boolean;
      error?: string;
    }>("/api/v1/leads/endorse", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/withdraw
   * Withdraw a pending connection request
   */
  withdrawConnection: (data: {
    invitation_id: string;
    account_id: string;
    lead_id?: string;
    appwrite_account_id?: string;
  }) =>
    request<{
      success: boolean;
      skipped?: boolean;
      error?: string;
    }>("/api/v1/leads/withdraw", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/import-invitations
   * Import pending invitations from LinkedIn
   */
  importInvitations: (data: {
    lead_sheet_id: string;
    account_id: string;
  }) =>
    request<{
      success: boolean;
      imported?: number;
      error?: string;
    }>("/api/v1/leads/import-invitations", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/search
   * Search LinkedIn profiles. Pass `keywords` as an array of strings so the
   * backend can run variation cycles (one Unipile search per variation, then
   * dedup). For single-keyword searches the array contains one element.
   */
  search: (data: {
    account_id: string;
    keywords?: string | string[];
    excluded_keywords?: string[];
    selectedFilters?: Record<string, unknown>;
    cursor_id?: string;
    workspace_id?: string;
  }) => {
    const { workspace_id, ...bodyData } = data;
    return request<{
      success: boolean;
      items?: unknown[];
      error?: string;
    }>("/api/v1/leads/search", {
      method: "POST",
      body: JSON.stringify(bodyData),
      headers: workspace_id ? { "x-workspace-id": workspace_id } : {},
    });
  },

  /**
   * POST /api/v1/leads/send-inmail
   * Send an InMail to a lead
   */
  sendInmail: (data: {
    profile_id: string;
    account_id: string;
    message: string;
    subject?: string;
    lead_id?: string;
    campaign_id?: string;
  }) =>
    request<{
      success: boolean;
      skipped?: boolean;
      error?: string;
    }>("/api/v1/leads/send-inmail", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/bulk-delete
   * Delete multiple leads from a lead sheet
   */
  bulkDelete: (data: {
    lead_sheet_id: string;
    lead_ids: string[];
  }) =>
    request<{
      success: boolean;
      message?: string;
      lead_sheet_id?: string;
      deleted_count?: number;
      failed_count?: number;
    }>("/api/v1/leads/bulk-delete", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/bulk-action
   * Delete, ignore or stop ignoring many leads of a lead sheet: the ticked ones (lead_ids) or everything the
   * current status filter / search matches (all_matching).
   */
  bulkAction: (data: {
    lead_sheet_id: string;
    action: "delete" | "ignore" | "unignore";
    lead_ids?: string[];
    all_matching?: { status?: string; q?: string };
  }) =>
    request<{ success: boolean; action: string; affected_count: number }>("/api/v1/leads/bulk-action", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/calculate-score
   * Calculate lead score using ML
   */
  calculateScore: (data: {
    lead_id: string;
    workspace_id?: string;
    account_id?: string;
  }) =>
    request<{
      success: boolean;
      score?: number;
      reasons?: string[];
      error?: string;
    }>("/api/v1/leads/calculate-score", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/import-connections
   * Import existing LinkedIn connections to a lead sheet
   */
  importExistingConnections: (data: {
    lead_sheet_id: string;
    account_id: string;
  }) =>
    request<{
      success: boolean;
      created_count?: number;
      skipped_count?: number;
      error?: string;
    }>("/api/v1/leads/import-connections", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/linkedin/sent-requests
   * Sync sent connection requests to a lead sheet
   */
  syncSentRequests: (data: {
    account_id: string;
    lead_sheet_id?: string;
    cursor?: string;
    limit?: number;
  }) =>
    request<{
      success: boolean;
      error?: string;
    }>("/api/v1/linkedin/sent-requests", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/csv-import
   * Import leads from CSV to a lead sheet
   */
  importCsv: (data: {
    lead_sheet_id: string;
    csv_url?: string;
    rows?: Array<Record<string, string>>;
    /** one id for every chunk of an import, so the chunks add up to a single import_runs row */
    import_run_id?: string;
    file_name?: string;
  }) =>
    request<{
      success: boolean;
      created_count?: number;
      skipped_count?: number;
      duplicate_count?: number;
      invalid_count?: number;
      import_run_id?: string | null;
      error?: string;
      errors?: string[];
    }>("/api/v1/leads/csv-import", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /** POST /api/v1/leads/import/preview: the dry run of a CSV import. Validates and de-duplicates, writes nothing. */
  previewImport: (data: { lead_sheet_id: string; rows: Array<Record<string, string>> }) =>
    request<ImportPreview>("/api/v1/leads/import/preview", { method: "POST", body: JSON.stringify({ ...data, source: "csv" }) }),

  /** GET /api/v1/leads/import-runs: who imported what into which list, newest first. */
  listImportRuns: (leadSheetId?: string | null) =>
    request<ImportRun[]>(`/api/v1/leads/import-runs${leadSheetId ? `?lead_sheet_id=${encodeURIComponent(leadSheetId)}` : ""}`, { method: "GET" }),

  /** GET /api/v1/lists/summary: per list, the campaigns using it, the quality mix, the last import and health flags. */
  listsSummary: () => request<ListSummary[]>("/api/v1/lists/summary", { method: "GET" }),

  /**
   * POST /api/v1/leads/search-url
   * Search LinkedIn profiles by URL list
   */
  searchUrl: (data: {
    account_id: string;
    url: string;
    cursor?: string;
    limit?: number;
    workspace_id?: string;
  }) => {
    const { workspace_id, ...bodyData } = data;
    return request<{
      success: boolean;
      items?: unknown[];
      paging?: { next_cursor?: string | null };
      error?: string;
    }>("/api/v1/leads/search-url", {
      method: "POST",
      body: JSON.stringify(bodyData),
      headers: workspace_id ? { "x-workspace-id": workspace_id } : {},
    });
  },

  /**
   * POST /api/v1/leads/search-salesnav
   * Search LinkedIn Sales Navigator profiles
   */
  searchSalesNav: (data: {
    account_id: string;
    searchParams: Record<string, unknown>;
    cursor?: string | null;
    workspace_id?: string;
  }) => {
    const { workspace_id, ...bodyData } = data;
    return request<{
      success: boolean;
      items?: unknown[];
      paging?: { next_cursor?: string | null; total_count?: number };
      cursor?: string | null;
      error?: string;
    }>("/api/v1/leads/search-salesnav", {
      method: "POST",
      body: JSON.stringify(bodyData),
      headers: workspace_id ? { "x-workspace-id": workspace_id } : {},
    });
  },

  /**
   * POST /api/v1/leads/import-post-engagers
   * Import leads who engaged with a post
   */
  importPostEngagers: (data: {
    target_count: number;
    account_id: string;
    social_id: string;
    lead_sheet_id?: string;
    campaign_id?: string;
  }) =>
    request<{
      success: boolean;
      imported?: number;
      error?: string;
    }>("/api/v1/leads/import-post-engagers", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/delete-selected
   * Delete selected leads from a lead sheet
   */
  deleteSelected: (data: {
    lead_ids: string[];
    lead_sheet_id: string;
  }) =>
    request<{
      success: boolean;
      deleted_count?: number;
      error?: string;
    }>("/api/v1/leads/delete-selected", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/import
   * Import profiles as leads into a lead sheet or campaign
   */
  importLeads: (data: {
    profiles: Array<Record<string, unknown>>;
    lead_sheet_id?: string;
    campaign_id?: string;
  }) =>
    request<{
      success: boolean;
      imported?: number;
      skipped?: number;
      error?: string;
    }>("/api/v1/leads/import", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/leads/auto-import
   * Kick off background import up to target_count profiles. Pass
   * `search_params.keywords` as an array to enable cartesian fan-out.
   */
  autoImport: (data: {
    target_count: number;
    search_params: {
      account_id: string;
      keywords?: string | string[];
      excluded_keywords?: string[];
      selectedFilters?: Record<string, unknown>;
      cursor_id?: string;
    };
    lead_sheet_id: string;
    campaign_id?: string;
  }) =>
    request<{ success: boolean; message?: string; error?: string }>(
      "/api/v1/leads/auto-import",
      { method: "POST", body: JSON.stringify(data) },
    ),

  /**
   * POST /api/v1/leads/auto-import-url
   * Background import using a LinkedIn or Sales Navigator search URL
   */
  autoImportUrl: (data: {
    target_count: number;
    search_params: { account_id: string; url: string };
    lead_sheet_id: string;
  }) =>
    request<{ success: boolean; message?: string; error?: string }>(
      "/api/v1/leads/auto-import-url",
      { method: "POST", body: JSON.stringify(data) },
    ),

  /**
   * POST /api/v1/leads/search-groups
   * Search LinkedIn group members
   */
  searchGroups: (data: {
    account_id: string;
    group_id?: string;
    keywords?: string;
    workspace_id?: string;
  }) => {
    const { workspace_id, ...bodyData } = data;
    return request<{
      success: boolean;
      items?: unknown[];
      error?: string;
    }>("/api/v1/leads/search-groups", {
      method: "POST",
      body: JSON.stringify(bodyData),
      headers: workspace_id ? { "x-workspace-id": workspace_id } : {},
    });
  },

  /**
   * GET /api/v1/unipile/filter-params
   * Returns autocomplete options for filters (LOCATION, INDUSTRY, etc.)
   */
  getFilterParams: (params: {
    account_id: string;
    type: string;
    keywords?: string;
    workspace_id?: string;
  }) => {
    const { workspace_id, ...rest } = params;
    const qs = new URLSearchParams({ account_id: rest.account_id, type: rest.type });
    if (rest.keywords?.trim()) qs.set("keywords", rest.keywords.trim());
    if (workspace_id) qs.set("workspace_id", workspace_id);
    return request<{
      success: boolean;
      data?: { parameters: Array<{ id: string; title?: string; name?: string; picture_url?: string; urn?: string }> };
      parameters?: Array<{ id: string; title?: string; name?: string; picture_url?: string; urn?: string }>;
      error?: string;
    }>(`/api/v1/unipile/filter-params?${qs.toString()}`, { method: "GET" });
  },
};

export interface FeedingCampaign { id: string; name: string; status: string }
export type RejectReason = "missing_url" | "not_linkedin_profile" | "missing_name" | "duplicate_in_file" | "duplicate_in_list";
export interface ImportPreview {
  total: number;
  new_count: number;
  duplicate_in_list: number;
  duplicate_in_file: number;
  invalid: number;
  missing_name: number;
  in_other_lists: number;
  other_list_rows: number[];
  other_lists: { id: string; name: string; count: number }[];
  lead_sheet: { id: string; name: string; lead_count: number };
  rejected: { index: number; reason: RejectReason }[];
  rejected_truncated: boolean;
  sample: { index: number; name: string; headline: string; company: string; profile_url: string }[];
  gate: { running: FeedingCampaign[]; paused: FeedingCampaign[]; requires_confirmation: boolean };
}
export interface ImportRun {
  id: string;
  lead_sheet_id: string | null;
  lead_sheet_name: string | null;
  source: string;
  file_name: string | null;
  status: "started" | "completed" | "failed" | string;
  rows_total: number | null;
  created_count: number | null;
  skipped_count: number | null;
  duplicate_count: number | null;
  invalid_count: number | null;
  feeds_running_campaign: boolean;
  error: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
}
export interface ListSummary {
  id: string;
  used_by: FeedingCampaign[];
  grades: { elite: number; hot: number; warm: number; cold: number; unscored: number };
  last_import: { at: string; status: string; created_count: number | null; source: string } | null;
  health: string[];
  /** People in the list counted from the leads table (the sheet's stored `lead_count` is also corrected by the server now). */
  lead_count?: number;
}

export type { LeadSheetWithLeads, LeadsListResponse };
