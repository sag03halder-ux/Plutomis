import type { OrgSeats, OrgSummary } from "@/lib/api/org-api";

const owner = { user_id: "u-owner", name: "Deepak Thakur", email: "deepak@example.com" };

/** A seats payload as the server sends it, with overrides. */
export function seatsFixture(over: Partial<OrgSeats> & { my?: Partial<OrgSeats["my_seat"]> } = {}): OrgSeats {
  const { my, ...rest } = over;
  return {
    purchased: 5,
    assigned: 3,
    reserved: 0,
    available: 2,
    subscription_status: "active",
    billing_owner: owner,
    can_buy: false,
    can_assign: false,
    limits: { linkedin_per_seat: 1, email_per_seat: 1 },
    my_seat: (() => {
      const base = { has_seat: true, seats: 1, linkedin_used: 0, email_used: 0, ...(my ?? {}) };
      const perLi = (rest.limits ?? { linkedin_per_seat: 1, email_per_seat: 1 }).linkedin_per_seat;
      const perEm = (rest.limits ?? { linkedin_per_seat: 1, email_per_seat: 1 }).email_per_seat;
      return { linkedin_limit: base.seats * perLi, email_limit: base.seats * perEm, ...base };
    })(),
    members: [],
    orphaned_accounts: [],
    ...rest,
  };
}

export function orgFixture(role: "owner" | "admin" | "member" = "owner", over: Partial<OrgSummary> = {}): OrgSummary {
  const manage = role !== "member";
  return {
    id: "org-1",
    name: "Deepak Thakur",
    slug: "deepak",
    kind: "personal",
    plan: "free",
    role,
    owner,
    billing_owner: owner,
    permissions: {
      can_manage_members: manage,
      can_manage_workspaces: manage,
      can_manage_billing: role === "owner",
      can_manage_branding: manage,
      can_create_workspace: manage,
      can_assign_seats: manage,
    },
    ...over,
  };
}
