/**
 * API client for LinkedIn and Email accounts
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import type { LinkedinAccount } from "@plutomis/shared-types";

interface EmailAccount {
  id: string;
  $id?: string;
  workspace_id: string;
  user_id?: string | null;
  // Display name shown in the Email Accounts list — sourced from either
  // the dedicated `name` column or `settings_json.fromName`, then from `email_address`
  name?: string | null;
  email_address: string;
  provider?: string | null;
  // SMTP
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean | null;
  smtp_user?: string | null;
  // IMAP — needed for the Email Accounts tab to display whether the account
  // is configured to receive replies / save Sent folder copies
  imap_host?: string | null;
  imap_port?: number | null;
  imap_secure?: boolean | null;
  imap_configured?: boolean;
  // Display + sending
  from_name?: string | null;
  from_email?: string | null;
  status: string | null;
  // Warmup + cadence
  warmup_enabled?: boolean | null;
  warmup_status?: string | null;
  warmup_started_at?: string | null;
  warmup_completed_at?: string | null;
  warmup_schedule?: string | null;
  daily_limit: number | null;
  sent_today?: number;
  last_sent_at?: string | null;
  last_sync_at?: string | null;
  error_message?: string | null;
  settings_json?: string | null;
  created_at: string;
  updated_at: string;
}

export interface MoveAccountCounts {
  campaigns: number;
  leads: number;
  leadSheets: number;
  feedAutomationSettings: number;
  scheduledPosts: number;
  generatedPosts?: number;
  feedActivity?: number;
  otherRecords?: number;
  tables?: Record<string, number>;
}

export interface MoveAccountBlocker {
  code: string;
  message: string;
  items?: Array<Record<string, unknown>>;
}

/** The preview (`dryRun: true`) and the real result share one shape: a preview has `willMove`, a real move has `moved`. */
export interface MoveAccountResponse {
  success: boolean;
  dryRun?: boolean;
  canMove?: boolean;
  blockers?: MoveAccountBlocker[];
  willMove?: MoveAccountCounts;
  moved?: MoveAccountCounts;
  staysBehind?: Record<string, number>;
  copied?: { suppressions: number };
  account?: LinkedinAccount;
}

interface GenerateAuthLinkResponse {
  success: boolean;
  url: string;
}

interface InMailCreditsResponse {
  success: boolean;
  data: {
    credits: number;
    used: number;
    remaining: number;
  };
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: { message: string; code?: string } | null }> {
  try {
    // Separate `headers` from the rest of options so the spread below does not
    // override the Content-Type we set here when callers also pass `options.headers`.
    const { headers: customHeaders, ...restOptions } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...restOptions,
      credentials: "include",
      headers: {
        ...(restOptions.body ? { "Content-Type": "application/json" } : {}),
        ...getAuthHeader(),
        ...(customHeaders || {}), // FIXED-ORDER-MARKER
      },
    });

    const body = await response.json();

    if (!response.ok || body.success === false) {
      return {
        data: null,
        // `code` is the machine readable reason when the server sent one (for example `seat_limit_reached`).
        error: { message: body.error?.message || body.error || "Request failed", ...(typeof body.error?.code === "string" ? { code: body.error.code } : {}) },
      };
    }

    // API responses use inconsistent envelope keys: `data`, `accounts`, `workspaces`, or no envelope at all.
    // Try every known shape before falling back to the whole body so we never hand a non-array to `.map()`.
    const unwrapped =
      body.data ??
      body.accounts ??
      body.workspaces ??
      body.campaigns ??
      body.lead_sheets ??
      body.sheets ??
      body.items ??
      body.results ??
      body;

    // Final guard: if caller expected an array (most endpoints here do), force the empty array when
    // the server returned an object — prevents `TypeError: x.map is not a function` from killing the page.
    const isLikelyListEndpoint =
      path.endsWith("/api/v1/email-accounts") ||
      path.endsWith("/api/v1/linkedin-accounts") ||
      path.includes("/api/v1/workspaces");

    const data = isLikelyListEndpoint && !Array.isArray(unwrapped) ? [] : unwrapped;

    return { data: data as T, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error" },
    };
  }
}

export const accountsApi = {
  // ============ LINKEDIN ACCOUNTS ============

  /**
   * POST /api/v1/linkedin-accounts/generate-auth-link
   * Generate auth link for connecting a new LinkedIn account
   */
  generateLinkedInAuthLink: (data: {
    workspace_id: string;
    redirect_url?: string;
  }) =>
    request<GenerateAuthLinkResponse>("/api/v1/linkedin-accounts/generate-auth-link", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/linkedin-accounts/reconnect-link
   * Generate a Unipile hosted-auth link for re-authorizing an EXISTING
   * LinkedIn account (vs. `generateLinkedInAuthLink` which creates a new one).
   * The backend uses the `account_id` (our DB UUID) to look up the Unipile
   * account id and pass it as `reconnect_account` to Unipile.
   */
  generateReconnectLink: (data: { account_id: string; redirect_url?: string }) =>
    request<GenerateAuthLinkResponse>("/api/v1/linkedin-accounts/reconnect-link", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * GET /api/v1/linkedin-accounts/connect-result
   * The newest refused connect of the signed-in user (the LinkedIn account already belongs to a different Plutomis account), or null.
   */
  getLinkedInConnectResult: () =>
    request<{ blocked: { id: string; blocked_at: string; code: string; message: string } | null }>("/api/v1/linkedin-accounts/connect-result"),

  /** POST /api/v1/linkedin-accounts/connect-result/dismiss: the person has seen it. */
  dismissLinkedInConnectResult: () =>
    request<{ success: boolean }>("/api/v1/linkedin-accounts/connect-result/dismiss", { method: "POST", body: JSON.stringify({}) }),

  /**
   * GET /api/v1/linkedin-accounts
   * List LinkedIn accounts
   */
  listLinkedInAccounts: (params: {
    workspace_id?: string;
    user_id?: string;
  }) => {
    const searchParams = new URLSearchParams();
    if (params.workspace_id) searchParams.set("workspace_id", params.workspace_id);
    if (params.user_id) searchParams.set("user_id", params.user_id);

    const query = searchParams.toString();
    return request<LinkedinAccount[]>(
      `/api/v1/linkedin-accounts${query ? `?${query}` : ""}`,
      { method: "GET" }
    );
  },

  /**
   * GET /api/v1/linkedin-accounts/:id
   * Get single LinkedIn account details
   */
  getLinkedInAccount: (id: string) =>
    request<LinkedinAccount>(`/api/v1/linkedin-accounts/${encodeURIComponent(id)}`, {
      method: "GET",
    }),

  /**
   * DELETE /api/v1/linkedin-accounts/:id
   * Disconnect/remove a LinkedIn account
   */
  disconnectLinkedInAccount: (account_id: string) =>
    request<{
      success: boolean;
      paused_campaigns_count?: number;
    }>("/api/v1/linkedin-accounts", {
      method: "DELETE",
      body: JSON.stringify({ account_id }),
    }),

  /**
   * GET /api/v1/linkedin-accounts/usage
   * What is attached to a LinkedIn account (counts only), for the Disconnect confirmation.
   */
  getLinkedInAccountUsage: (account_id: string) =>
    request<{ campaigns: number; active_campaigns: number; lists: number; leads: number }>(
      `/api/v1/linkedin-accounts/usage?account_id=${encodeURIComponent(account_id)}`,
      { method: "GET" },
    ),

  /**
   * POST /api/v1/linkedin-accounts/update-data
   * Update LinkedIn account settings.
   *
   * Source of truth = weekly_*_limit (whole numbers from the shared limit registry,
   * 10 to 200). daily_* is computed at runtime from `floor(weekly/7)` on the backend.
   * The body is strict: a field that is not listed here is a 400.
   */
  updateLinkedInAccount: (data: {
    account_id: string;
    weekly_connection_limit?: number;
    weekly_message_limit?: number;
    weekly_inmail_limit?: number;
    connection_min_delay?: number;
    connection_max_delay?: number;
    message_min_delay?: number;
    message_max_delay?: number;
    inmail_min_delay?: number;
    inmail_max_delay?: number;
  }) =>
    request<{
      success: boolean;
      data?: LinkedinAccount;
    }>("/api/v1/linkedin-accounts/update-data", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/linkedin-accounts/refresh-data
   * Refresh LinkedIn account data from Unipile
   */
  refreshLinkedInAccount: (data: { account_id: string }) =>
    request<{
      success: boolean;
      data?: Record<string, unknown>;
      error?: string;
    }>("/api/v1/linkedin-accounts/refresh-data", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/linkedin-accounts/verify-salesnav
   * Verify if account has Sales Navigator.
   * `request()` unwraps the `data` envelope, so this is the inner payload.
   */
  verifySalesNav: (data: { account_id: string }) =>
    request<{
      verified: boolean;
      linkedin_account_type: string;
      /** "unipile" = checked live just now; "stored" = Unipile was unreachable, last known type. */
      source: "unipile" | "stored";
      account_id: string;
    }>("/api/v1/linkedin-accounts/verify-salesnav", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/linkedin-accounts/move
   * Move an account, with everything that belongs to it, to another workspace you own. The only way an account
   * changes workspace (connecting never moves one). With `dry_run: true` nothing is written and the answer says what
   * would move (`willMove`), what stays (`staysBehind`) and what blocks it (`blockers`).
   */
  moveLinkedInAccount: (data: {
    account_id: string;
    target_workspace_id: string;
    dry_run?: boolean;
  }) =>
    request<MoveAccountResponse>("/api/v1/linkedin-accounts/move", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/linkedin/inmail-credits
   * Get InMail credits for an account
   */
  getInMailCredits: (data: { account_id: string }) =>
    request<InMailCreditsResponse>("/api/v1/linkedin/inmail-credits", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // ============ EMAIL ACCOUNTS ============

  /**
   * GET /api/v1/email-accounts
   * List email accounts for workspace
   */
  listEmailAccounts: (workspaceId: string) =>
    request<EmailAccount[]>("/api/v1/email-accounts", {
      method: "GET",
      headers: {
        "x-workspace-id": workspaceId,
      },
    }),

  /**
   * POST /api/v1/email-accounts
   * Connect a new email account (SMTP)
   */
  connectEmailAccount: (data: {
    workspace_id: string;
    email: string;
    smtp_host: string;
    smtp_port?: number;
    smtp_secure?: boolean;
    smtp_user: string;
    smtp_pass: string;
    from_name?: string;
    from_email?: string;
    // IMAP — optional. When omitted, the backend auto-derives IMAP host/port
    // from the email domain (gmail.com → imap.gmail.com, outlook.com → outlook.office365.com, etc).
    // Custom IMAP servers (cPanel / WorkMail / etc.) must supply these explicitly.
    imap_host?: string;
    imap_port?: number;
    imap_secure?: boolean;
    // Warmup — opt-in. When enabled, daily send limit scales from 2 to 50 over 14 days.
    warmup_enabled?: boolean;
  }) =>
    request<{
      success: boolean;
      account?: EmailAccount;
      imap_connected?: boolean | null;
      imap_skipped?: boolean;
      imap_error?: string | null;
      error?: string;
    }>("/api/v1/email-accounts", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * PUT /api/v1/email-accounts/:id
   * Update email account settings
   */
  updateEmailAccount: (
    id: string,
    data: {
      email?: string;
      smtp_host?: string;
      smtp_port?: number;
      smtp_secure?: boolean;
      smtp_user?: string;
      smtp_pass?: string;
      from_name?: string;
      from_email?: string;
      daily_limit?: number;
      status?: "active" | "paused";
      imap_host?: string;
      imap_port?: number;
      imap_secure?: boolean;
      warmup_enabled?: boolean;
    }
  ) =>
    request<{
      success: boolean;
      account?: EmailAccount;
      error?: string;
    }>(`/api/v1/email-accounts/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  /**
   * DELETE /api/v1/email-accounts/:id
   * Delete/disconnect an email account
   */
  deleteEmailAccount: (id: string, workspaceId: string) =>
    request<{
      success: boolean;
      error?: string;
    }>(`/api/v1/email-accounts/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: {
        "x-workspace-id": workspaceId,
      },
    }),

  /**
   * POST /api/v1/email-accounts/:id/refresh
   * Refresh email account connection
   */
  refreshEmailAccount: (id: string, workspaceId?: string) =>
    request<{
      success: boolean;
      account?: EmailAccount;
      error?: string;
    }>(`/api/v1/email-accounts/${encodeURIComponent(id)}/refresh`, {
      method: "POST",
      headers: workspaceId ? { "x-workspace-id": workspaceId } : {},
    }),

  /**
   * POST /api/v1/email-accounts/test
   * Test email account connection
   */
  testEmailConnection: (data: {
    workspace_id: string;
    smtp_host: string;
    smtp_port?: number;
    smtp_secure?: boolean;
    smtp_user: string;
    smtp_pass: string;
    from_email?: string;
  }) =>
    request<{
      success: boolean;
      error?: string;
    }>("/api/v1/email-accounts/test", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * GET /api/v1/workspaces
   * List workspaces for the current user
   */
  listWorkspaces: () =>
    request<Array<{ id: string; name: string }>>("/api/v1/workspaces", {
      method: "GET",
    }),

  // ============ LINKEDIN CONNECT LINKS ============
  // A member makes a link, sends it to someone without a Plutomis account, and that person connects their LinkedIn account into this workspace.

  /**
   * POST /api/v1/linkedin-accounts/connect-invites
   * Make a connect link. `invite.url` comes back only here (the server keeps a hash), so it must be copied now.
   * A seat refusal is HTTP 409 with code seat_required | seat_limit_reached | no_seats_available and a message meant for the person.
   */
  createConnectInvite: (data: { workspace_id: string; label?: string; expires_in_hours?: ConnectInviteExpiryHours }) =>
    request<{ success: true; invite: CreatedConnectInvite }>("/api/v1/linkedin-accounts/connect-invites", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /** GET /api/v1/linkedin-accounts/connect-invites?workspace_id=… */
  listConnectInvites: (workspaceId: string) =>
    request<{ success: true; invites: ConnectInvite[] }>(`/api/v1/linkedin-accounts/connect-invites?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "GET",
    }),

  /** POST /api/v1/linkedin-accounts/connect-invites/:id/revoke (409 not_revocable when it is no longer pending or opened). */
  revokeConnectInvite: (id: string, workspaceId: string) =>
    request<{ success: true }>(`/api/v1/linkedin-accounts/connect-invites/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
      body: JSON.stringify({ workspace_id: workspaceId }),
    }),

  /** GET /api/v1/linkedin-connect/:token (public, no login). */
  getPublicConnectInvite: (token: string, signal?: AbortSignal) =>
    publicRequest<PublicConnectInvite>(`/api/v1/linkedin-connect/${encodeURIComponent(token)}`, { method: "GET", signal }),

  /** POST /api/v1/linkedin-connect/:token/start (public, no login): the Unipile hosted sign-in page to send the person to. */
  startPublicConnectInvite: (token: string) =>
    publicRequest<{ success: true; url: string }>(`/api/v1/linkedin-connect/${encodeURIComponent(token)}/start`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
};

/* ─── connect links: types and the public request ─── */

export type ConnectInviteStatus = "pending" | "opened" | "connected" | "refused" | "revoked" | "expired";
export type ConnectInviteExpiryHours = 24 | 72 | 168;

export interface ConnectInvite {
  id: string;
  label: string | null;
  status: ConnectInviteStatus;
  expires_at: string;
  created_at: string;
  created_by_name: string | null;
  account_name: string | null;
  refusal_message: string | null;
}

export interface CreatedConnectInvite {
  id: string;
  /** The shareable link. Returned only when the link is made. */
  url: string;
  label: string | null;
  status: ConnectInviteStatus;
  expires_at: string;
  created_at: string;
}

export interface PublicConnectInvite {
  success: true;
  status: ConnectInviteStatus;
  workspace_name: string;
  /** First name of the member who made the link. */
  invited_by: string;
  label: string | null;
  expires_at: string;
  account_name: string | null;
}

export interface PublicRequestError {
  message: string;
  /** The server's reason: not_found, expired, used, revoked, unavailable. */
  code?: string;
  /** HTTP status; 0 when the request did not reach the server. */
  status: number;
}

/**
 * The public connect page's request: no cookies, no Authorization header (the person opening the link has no Plutomis account), and the HTTP
 * status kept so the page can tell "not found" from "expired" from a network failure.
 */
async function publicRequest<T>(path: string, options: RequestInit = {}): Promise<{ data: T | null; error: PublicRequestError | null }> {
  try {
    const response = await fetch(`${API_URL}${path}`, {
      ...options,
      credentials: "omit",
      headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}) },
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || body.success === false) {
      const code = typeof body?.error?.code === "string" ? body.error.code : undefined;
      const message = typeof body?.error?.message === "string" ? body.error.message : typeof body?.error === "string" ? body.error : "Request failed";
      return { data: null, error: { message, status: response.status, ...(code ? { code } : {}) } };
    }
    return { data: body as T, error: null };
  } catch (err: any) {
    if (err?.name === "AbortError") throw err;
    return { data: null, error: { message: err?.message || "Network error", status: 0 } };
  }
}

export type { EmailAccount, GenerateAuthLinkResponse, InMailCreditsResponse };
