/**
 * Organization client: the signed-in person's organization, its people, invitations and shared seats.
 * Built to the contract in v2/docs/org-subscriptions.md (section 3). The server answers either `{ success, data }` or the bare
 * object; `unwrap` accepts both so the screens do not care which one the API builder chose.
 */
import { apiJson } from "./http";

export type OrgRole = "owner" | "admin" | "member";
export type OrgPlan = "free" | "whitelabel";

export interface OrgPerson {
  user_id: string;
  name: string | null;
  email: string | null;
}

export interface OrgPermissions {
  can_manage_members: boolean;
  can_manage_workspaces: boolean;
  can_manage_billing: boolean;
  can_manage_branding: boolean;
  can_create_workspace: boolean;
  /** Owner or admin: assign and unassign seats. */
  can_assign_seats: boolean;
}

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  /** `personal` for a customer's own org, `shared` for the legacy multi-customer org, `whitelabel` for old white label orgs. */
  kind: "personal" | "shared" | "whitelabel" | string;
  plan: OrgPlan;
  role: OrgRole;
  owner: OrgPerson;
  billing_owner: OrgPerson;
  permissions: OrgPermissions;
}

export interface OrgMember {
  user_id: string;
  name: string | null;
  email: string | null;
  role: OrgRole;
  workspace_ids: string[];
  last_seen_at: string | null;
}

export type InvitationStatus = "pending" | "expired" | "accepted" | "revoked" | string;

export interface OrgInvitation {
  id: string;
  email: string;
  role: Exclude<OrgRole, "owner">;
  workspace_ids: string[];
  expires_at: string;
  status: InvitationStatus;
}

export interface OrgMembersResponse {
  members: OrgMember[];
  invitations: OrgInvitation[];
}

/** One seat = this many accounts of each kind. Both are numbers (no unlimited). */
export interface SeatLimits {
  linkedin_per_seat: number;
  email_per_seat: number;
}

export interface MySeat {
  has_seat: boolean;
  /** How many seats this person holds (several can be given to one person). */
  seats: number;
  linkedin_used: number;
  email_used: number;
  /** What they may connect in total: their seats times the per-seat limit (the server computes it). */
  linkedin_limit: number;
  email_limit: number;
}

/** One person's seat, as the owner or an admin sees it (only sent when `can_assign`). */
export interface OrgSeatMember {
  user_id: string;
  name: string | null;
  email: string | null;
  role: OrgRole;
  has_seat: boolean;
  /** How many seats this person holds (0 = none). */
  seats: number;
  linkedin_accounts: number;
  email_accounts: number;
}

/** An account whose seat holder lost the seat or left: it keeps working until someone disconnects it or reassigns the seat. */
export interface OrphanedAccount {
  id: string;
  kind: "linkedin" | "email";
  name: string;
  workspace_name: string;
}

export interface OrgSeats {
  purchased: number;
  assigned: number;
  /** Held by invitations created with "assign a seat" until accepted, revoked or expired. */
  reserved: number;
  available: number;
  subscription_status: string | null;
  billing_owner: OrgPerson;
  can_buy: boolean;
  can_assign: boolean;
  limits: SeatLimits;
  my_seat: MySeat;
  members: OrgSeatMember[];
  orphaned_accounts: OrphanedAccount[];
}

export interface InviteInput {
  email: string;
  role: Exclude<OrgRole, "owner">;
  workspace_ids: string[];
  /** Give the new person a seat now (reserved until they accept). */
  assign_seat?: boolean;
}

/** Takes `{ data: x }`, `{ success, data: x }` or `x`. */
export function unwrap<T>(res: unknown): T {
  if (res && typeof res === "object" && "data" in (res as object) && (res as { data: unknown }).data !== undefined) return (res as { data: T }).data;
  return res as T;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const person = (v: unknown): OrgPerson => {
  const o = isObj(v) ? v : {};
  return { user_id: String(o.user_id ?? ""), name: typeof o.name === "string" ? o.name : null, email: typeof o.email === "string" ? o.email : null };
};

/** A seats payload, or null when the answer is not the seats shape (an older server, an error page). Never guesses numbers. */
export function parseOrgSeats(raw: unknown): OrgSeats | null {
  const o = unwrap<unknown>(raw);
  if (!isObj(o) || typeof o.purchased !== "number" || !isObj(o.my_seat)) return null;
  const purchased = num(o.purchased);
  const assigned = num(o.assigned);
  const reserved = num(o.reserved);
  const lim = isObj(o.limits) ? o.limits : {};
  const my = o.my_seat;
  return {
    purchased,
    assigned,
    reserved,
    available: typeof o.available === "number" ? Math.max(0, num(o.available)) : Math.max(0, purchased - assigned - reserved),
    subscription_status: typeof o.subscription_status === "string" ? o.subscription_status : null,
    billing_owner: person(o.billing_owner),
    can_buy: o.can_buy === true,
    can_assign: o.can_assign === true,
    limits: { linkedin_per_seat: Math.max(1, num(lim.linkedin_per_seat, 1)), email_per_seat: Math.max(1, num(lim.email_per_seat, 1)) },
    my_seat: (() => {
      const hasSeat = my.has_seat === true;
      const seatsHeld = typeof my.seats === "number" ? Math.max(0, num(my.seats)) : hasSeat ? 1 : 0;
      const li = Math.max(1, num(lim.linkedin_per_seat, 1));
      const em = Math.max(1, num(lim.email_per_seat, 1));
      return {
        has_seat: hasSeat,
        seats: seatsHeld,
        linkedin_used: num(my.linkedin_used),
        email_used: num(my.email_used),
        // an older server sends only the per-seat limits: one seat then
        linkedin_limit: typeof my.linkedin_limit === "number" ? Math.max(0, num(my.linkedin_limit)) : seatsHeld * li,
        email_limit: typeof my.email_limit === "number" ? Math.max(0, num(my.email_limit)) : seatsHeld * em,
      };
    })(),
    members: Array.isArray(o.members)
      ? o.members.filter(isObj).map((m) => ({
          user_id: String(m.user_id ?? ""),
          name: typeof m.name === "string" ? m.name : null,
          email: typeof m.email === "string" ? m.email : null,
          role: m.role === "owner" || m.role === "admin" ? m.role : "member",
          has_seat: m.has_seat === true,
          seats: typeof m.seats === "number" ? Math.max(0, num(m.seats)) : m.has_seat === true ? 1 : 0,
          linkedin_accounts: num(m.linkedin_accounts),
          email_accounts: num(m.email_accounts),
        }))
      : [],
    orphaned_accounts: Array.isArray(o.orphaned_accounts)
      ? o.orphaned_accounts.filter(isObj).map((a) => ({
          id: String(a.id ?? ""),
          kind: a.kind === "email" ? "email" : "linkedin",
          name: String(a.name ?? "Account"),
          workspace_name: String(a.workspace_name ?? ""),
        }))
      : [],
  };
}

export function parseOrgSummary(raw: unknown): OrgSummary | null {
  const o = unwrap<unknown>(raw);
  if (!isObj(o) || typeof o.id !== "string" || (o.role !== "owner" && o.role !== "admin" && o.role !== "member")) return null;
  const p = isObj(o.permissions) ? o.permissions : {};
  const flag = (k: string) => p[k] === true;
  return {
    id: o.id,
    name: typeof o.name === "string" ? o.name : "Your organization",
    slug: typeof o.slug === "string" ? o.slug : "",
    kind: typeof o.kind === "string" ? o.kind : "personal",
    plan: o.plan === "whitelabel" ? "whitelabel" : "free",
    role: o.role,
    owner: person(o.owner),
    billing_owner: person(o.billing_owner ?? o.owner),
    permissions: {
      can_manage_members: flag("can_manage_members"),
      can_manage_workspaces: flag("can_manage_workspaces"),
      can_manage_billing: flag("can_manage_billing"),
      can_manage_branding: flag("can_manage_branding"),
      can_create_workspace: flag("can_create_workspace"),
      can_assign_seats: flag("can_assign_seats") || o.role === "owner" || o.role === "admin",
    },
  };
}

export const orgApi = {
  current: async (signal?: AbortSignal): Promise<OrgSummary | null> => parseOrgSummary(await apiJson<unknown>("/api/v1/orgs/current", { signal })),
  members: async (signal?: AbortSignal): Promise<OrgMembersResponse> => {
    const d = unwrap<Partial<OrgMembersResponse>>(await apiJson<unknown>("/api/v1/orgs/current/members", { signal }));
    return { members: Array.isArray(d?.members) ? d.members : [], invitations: Array.isArray(d?.invitations) ? d.invitations : [] };
  },
  seats: async (signal?: AbortSignal): Promise<OrgSeats | null> => parseOrgSeats(await apiJson<unknown>("/api/v1/orgs/current/seats", { signal })),
  invite: (input: InviteInput) => apiJson<unknown>("/api/v1/orgs/current/invitations", { method: "POST", body: input }),
  resendInvite: (id: string) => apiJson<unknown>(`/api/v1/orgs/current/invitations/${encodeURIComponent(id)}/resend`, { method: "POST" }),
  revokeInvite: (id: string) => apiJson<unknown>(`/api/v1/orgs/current/invitations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  updateMember: (userId: string, patch: { role?: Exclude<OrgRole, "owner">; workspace_ids?: string[] }) =>
    apiJson<unknown>(`/api/v1/orgs/current/members/${encodeURIComponent(userId)}`, { method: "PATCH", body: patch }),
  /** `quantity` seats for this person (1 when left out; 0 gives them all back). */
  assignSeat: (userId: string, quantity?: number) =>
    apiJson<unknown>(`/api/v1/orgs/current/seats/${encodeURIComponent(userId)}`, { method: "PUT", ...(quantity === undefined ? {} : { body: { quantity } }) }),
  unassignSeat: (userId: string) => apiJson<unknown>(`/api/v1/orgs/current/seats/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  removeMember: (userId: string) => apiJson<unknown>(`/api/v1/orgs/current/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  /** The owner takes over billing after an ownership transfer (refused while the old payer's subscription is still running). */
  claimBilling: () => apiJson<unknown>("/api/v1/orgs/current/billing-owner", { method: "POST" }),
  transferOwnership: (userId: string, confirmEmail: string) =>
    apiJson<unknown>("/api/v1/orgs/current/transfer-ownership", { method: "POST", body: { user_id: userId, confirm_email: confirmEmail } }),
};

/** Server error codes this UI knows how to say in plain words. Anything else falls back to the server's message. */
export const ORG_ERROR_COPY: Record<string, string> = {
  workspace_required: "Choose at least one workspace for a member.",
  already_in_another_org: "That person already belongs to another organization. Ask them to use a different email address.",
  workspace_create_forbidden: "Only owners and admins can create workspaces. Ask an admin.",
  billing_in_use: "The current billing owner still has an active subscription. Ask them to cancel it first.",
  no_seats_available: "No seats available. Every purchased seat is assigned or reserved.",
  seat_required: "You do not have a seat. Ask an admin to assign one.",
  seat_limit_reached: "Your seat has reached its limit for that kind of account.",
};
