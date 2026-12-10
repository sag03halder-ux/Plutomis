/**
 * Fixtures for the Accounts tests and screenshots. They are the shapes the API really returns (snake_case LinkedIn rows,
 * email rows), with invented people and addresses. Nothing here ships in the app bundle.
 */
import type { EmailAccount } from "@/lib/api/accounts-api";

export const WORKSPACE_ID = "ws-00000000-0000-4000-8000-000000000001";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A quiet abstract avatar drawn as an SVG data URL (no photos, no real people). */
export function avatarDataUrl(a: string, b: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="96" height="96" fill="url(#g)"/><circle cx="48" cy="38" r="16" fill="rgba(255,255,255,.55)"/><path d="M16 96c4-22 18-32 32-32s28 10 32 32z" fill="rgba(255,255,255,.55)"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function linkedInRow(over: Record<string, unknown> = {}) {
  return {
    id: "li-1",
    $id: "li-1",
    workspace_id: WORKSPACE_ID,
    user_id: "user-1",
    account_id: "unipile-li-1",
    unipile_account_id: "unipile-li-1",
    account_name: "Priya Raman",
    name: "Priya Raman",
    headline: "Head of Growth at Northwind Analytics",
    location: "Bengaluru, India",
    status: "active",
    is_premium: true,
    connections_count: 1842,
    profile_picture_url: null,
    profile_url: null,
    last_activity: ago(12),
    daily_limit: 5000,
    weekly_connection_limit: 100,
    weekly_message_limit: 100,
    weekly_inmail_limit: 100,
    connection_min_delay: 10,
    connection_max_delay: 200,
    message_min_delay: 10,
    message_max_delay: 200,
    inmail_min_delay: 10,
    inmail_max_delay: 200,
    linkedin_account_type: "classic",
    created_at: "2026-09-14T08:30:00.000Z",
    updated_at: ago(12),
    workspace_name: "Northwind outreach",
    ...over,
  };
}

export function emailRow(over: Partial<EmailAccount> & Record<string, unknown> = {}) {
  return {
    id: "em-1",
    $id: "em-1",
    workspace_id: WORKSPACE_ID,
    user_id: "user-1",
    name: "Priya at Northwind",
    provider: "gmail",
    email_address: "priya@northwind.example",
    smtp_host: "smtp.gmail.com",
    smtp_port: 587,
    smtp_secure: false,
    smtp_user: "priya@northwind.example",
    imap_host: "imap.gmail.com",
    imap_port: 993,
    imap_secure: true,
    imap_configured: true,
    from_name: "Priya at Northwind",
    from_email: "priya@northwind.example",
    status: "active",
    warmup_enabled: false,
    warmup_status: null,
    sent_today: 12,
    daily_limit: 50,
    last_sent_at: ago(35),
    last_sync_at: ago(35),
    error_message: null,
    settings_json: null,
    created_at: "2026-09-20T10:00:00.000Z",
    updated_at: ago(35),
    ...over,
  };
}

export const linkedInHealthy = [
  linkedInRow({ profile_picture_url: avatarDataUrl("#6d8cff", "#8f6dff") }),
  linkedInRow({ id: "li-2", account_id: "unipile-li-2", account_name: "Tomas Lindqvist", name: "Tomas Lindqvist", headline: "Founder, Lindqvist Studio", location: "Gothenburg, Sweden", is_premium: false, connections_count: 612, last_activity: ago(190), weekly_connection_limit: 50, weekly_message_limit: 150, weekly_inmail_limit: 20, profile_picture_url: avatarDataUrl("#f59e7b", "#f06c9b") }),
];

export const linkedInProblems = [
  linkedInHealthy[0],
  linkedInRow({ id: "li-3", account_id: "unipile-li-3", account_name: "Amara Nwosu", name: "Amara Nwosu", headline: "Partnerships Lead at Cobalt Freight", status: "reauth_required", is_premium: false, connections_count: 903, last_activity: ago(60 * 26) }),
  linkedInRow({ id: "li-4", account_id: "unipile-li-4", account_name: "Jonas Becker", name: "Jonas Becker", headline: "Sales Director, Becker & Sons", status: "disconnected", is_premium: true, connections_count: 3120, last_activity: ago(60 * 24 * 9) }),
];

const NAMES = ["Priya Raman", "Tomas Lindqvist", "Amara Nwosu", "Jonas Becker", "Lucia Fernandez", "Kenji Watanabe", "Sofia Marchetti", "Daniel Osei", "Ingrid Solheim"];
export const linkedInMany = NAMES.map((n, i) =>
  linkedInRow({
    id: `li-m${i}`,
    account_id: `unipile-m${i}`,
    account_name: n,
    name: n,
    headline: ["Growth lead", "Founder", "Partnerships", "Sales director", "Marketing manager", "RevOps", "Account executive", "Head of Sales", "CEO"][i],
    status: i === 2 ? "reauth_required" : "active",
    last_activity: ago(20 + i * 97),
    connections_count: 400 + i * 233,
    is_premium: i % 3 === 0,
  }),
);

export const emailHealthy = [
  emailRow({ warmup_enabled: true, warmup_status: "in_progress" }),
  emailRow({ id: "em-2", name: "Sales at Lindqvist Studio", email_address: "sales@lindqvist.example", from_email: "sales@lindqvist.example", provider: "outlook", smtp_host: "smtp.office365.com", sent_today: 50, daily_limit: 50, last_sent_at: ago(4), imap_host: "outlook.office365.com" }),
];

export const emailProblems = [
  emailHealthy[0],
  emailRow({ id: "em-3", name: "Support at Cobalt", email_address: "support@cobalt.example", from_email: "support@cobalt.example", provider: "smtp", smtp_host: "smtp.cobalt.example", status: "error", error_message: "Authentication failed: the password was rejected", sent_today: 0, imap_host: null, imap_port: null, imap_configured: false, last_sent_at: ago(60 * 50) }),
  emailRow({ id: "em-4", name: "Hello at Becker", email_address: "hello@becker.example", from_email: "hello@becker.example", status: "paused", sent_today: 0, daily_limit: 25, last_sent_at: ago(60 * 24 * 3) }),
];

export const profileActive = { success: true, data: { active_seats: 3, subscription_status: "active", subscription_expires: null, price_per_seat: "25.00" } };
export const profileNone = { success: true, data: { active_seats: 0, subscription_status: "inactive", subscription_expires: null, price_per_seat: "25.00" } };
