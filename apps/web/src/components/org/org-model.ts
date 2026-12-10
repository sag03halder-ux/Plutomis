/**
 * The rules of the organization screens, as plain functions: who may do what to whom, what the seat meter says, when the workspace
 * switcher offers "Add workspace". Pure, so the rules are tested without a browser and the components only draw the answers.
 * They mirror the permission table in v2/docs/org-subscriptions.md; the server enforces the same rules, this only avoids offering
 * a button that would be refused.
 */
import type { OrgPerson, OrgRole, OrgSeatMember, OrgSeats, OrgSummary } from "@/lib/api/org-api";
import { ORG_ERROR_COPY } from "@/lib/api/org-api";

/** The person's best name for a sentence: name, then email, then a plain fallback. */
export const displayName = (p: Pick<OrgPerson, "name" | "email"> | null | undefined, fallback = "the billing owner"): string => p?.name?.trim() || p?.email?.trim() || fallback;

/** Roles that may assign seats (owner and admin). */
export const canAssignSeats = (role: OrgRole | null | undefined): boolean => role === "owner" || role === "admin";

/** A member needs at least one EXISTING workspace; an admin sees all of them. Returns the message to show, or null when fine. */
export function inviteWorkspaceProblem(role: "admin" | "member", workspaceIds: string[], available: string[]): string | null {
  if (role !== "member") return null;
  if (workspaceIds.filter((id) => available.includes(id)).length > 0) return null;
  return available.length === 0 ? "Create a workspace first, then invite your team to it." : "Choose at least one workspace for a member.";
}

/* ─── seats ───
 * Named seats: the owner or an admin assigns a seat to a person. 1 seat = 1 LinkedIn account + 1 email account (the limits come from the server).
 * A person without a seat connects nothing. "Unknown" is its own state and never turns into 0.
 */

export const SEAT_EXPLAINER = "1 seat = 1 LinkedIn account + 1 email account.";

export type SeatsSummary =
  | { kind: "unknown" }
  | {
      kind: "none" | "ok" | "full";
      purchased: number;
      assigned: number;
      reserved: number;
      available: number;
      percent: number;
      /** "3 of 5 seats assigned" */
      headline: string;
      /** "2 available", or why none are */
      availability: string;
      /** "1 reserved for a pending invitation", or null */
      reservedNote: string | null;
      canAssign: boolean;
      canBuy: boolean;
      /** The one button for owners; null for everyone else. */
      buyLabel: string | null;
      /** Said to people who cannot buy when nothing is free. */
      askNote: string | null;
    };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function seatsSummary(seats: OrgSeats | null): SeatsSummary {
  if (!seats) return { kind: "unknown" };
  const purchased = Math.max(0, seats.purchased);
  const assigned = Math.max(0, seats.assigned);
  const reserved = Math.max(0, seats.reserved);
  const available = Math.max(0, seats.available);
  const owner = displayName(seats.billing_owner);
  const percent = purchased > 0 ? Math.min(100, Math.round(((assigned + reserved) / purchased) * 100)) : 0;
  const reservedNote = reserved > 0 ? `${plural(reserved, "seat is", "seats are")} reserved for pending invitations.` : null;
  if (purchased <= 0) {
    return {
      kind: "none", purchased, assigned, reserved, available: 0, percent: 0, headline: "No seats yet", availability: "Buy a seat, then assign it to a person.",
      reservedNote, canAssign: seats.can_assign, canBuy: seats.can_buy, buyLabel: seats.can_buy ? "Buy seats" : null,
      askNote: seats.can_buy ? null : `Your organization has no seats yet. Ask ${owner} to buy seats.`,
    };
  }
  const headline = `${assigned} of ${purchased} ${purchased === 1 ? "seat" : "seats"} assigned`;
  if (available <= 0) {
    return {
      kind: "full", purchased, assigned, reserved, available: 0, percent, headline, availability: "No seats available", reservedNote,
      canAssign: seats.can_assign, canBuy: seats.can_buy, buyLabel: seats.can_buy ? "Add seats" : null,
      askNote: seats.can_buy ? null : `No seats available. Ask ${owner} to add seats.`,
    };
  }
  return { kind: "ok", purchased, assigned, reserved, available, percent, headline, availability: `${available} available`, reservedNote, canAssign: seats.can_assign, canBuy: seats.can_buy, buyLabel: seats.can_buy ? "Add seats" : null, askNote: null };
}

/** What a person sees about their own seat on the Accounts page. */
export type MySeatView =
  | { known: false }
  | {
      known: true;
      hasSeat: boolean;
      /** how many seats this person holds */
      seats: number;
      linkedin: { used: number; limit: number; full: boolean };
      email: { used: number; limit: number; full: boolean };
      /** "LinkedIn 0 of 1, Email 0 of 1 on your seat" or "... on your 3 seats" (null without a seat) */
      line: string | null;
      /** Why LinkedIn may not connect; null when it may. */
      linkedinBlocked: string | null;
      emailBlocked: string | null;
      /** For people without a seat: the sentence, and the action open to them. */
      noSeat: string | null;
      action: { kind: "assign"; label: string } | { kind: "buy"; label: string } | { kind: "ask"; text: string } | null;
    };

const COMMUNITY_EDITION = true;

export function mySeatView(seats: OrgSeats | null): MySeatView {
  // Plutomis Community has no seats: everyone in the workspace can connect accounts.
  if (!seats || COMMUNITY_EDITION) return { known: false };
  const owner = displayName(seats.billing_owner);
  const my = seats.my_seat;
  // the allowance is the person's seats times the per-seat limit, computed by the server
  const li = { used: my.linkedin_used, limit: my.linkedin_limit, full: my.linkedin_used >= my.linkedin_limit };
  const em = { used: my.email_used, limit: my.email_limit, full: my.email_used >= my.email_limit };
  if (!my.has_seat) {
    // Someone who can assign seats can give themselves one; an owner with nothing purchased buys first.
    const none = seats.purchased <= 0;
    const noSeat = none ? `Your organization has no seats yet.${seats.can_buy ? "" : ` Ask ${owner} to buy seats.`}` : "You do not have a seat. " + (seats.can_assign ? "Assign one to yourself in Organization." : `Ask ${owner} to assign one.`);
    const action: Extract<MySeatView, { known: true }>["action"] = none ? (seats.can_buy ? { kind: "buy", label: "Buy seats" } : { kind: "ask", text: `Ask ${owner} to buy seats.` }) : seats.can_assign ? { kind: "assign", label: "Open Organization" } : { kind: "ask", text: `Ask ${owner} to assign one.` };
    return { known: true, hasSeat: false, seats: 0, linkedin: li, email: em, line: null, linkedinBlocked: noSeat, emailBlocked: noSeat, noSeat, action };
  }
  const held = Math.max(1, my.seats);
  const blockedFor = (kind: "LinkedIn" | "email", c: { used: number; limit: number }) =>
    held === 1
      ? `Your seat already has its ${kind === "LinkedIn" ? "LinkedIn" : "email"} ${c.limit === 1 ? "account" : "accounts"} (${c.used} of ${c.limit}). Disconnect one to connect another.`
      : `Your ${held} seats already have their ${c.limit} ${kind === "LinkedIn" ? "LinkedIn" : "email"} accounts (${c.used} of ${c.limit}). Disconnect one to connect another.`;
  return {
    known: true, hasSeat: true, seats: held, linkedin: li, email: em,
    line: `LinkedIn ${li.used} of ${li.limit}, Email ${em.used} of ${em.limit} on your ${held === 1 ? "seat" : `${held} seats`}`,
    linkedinBlocked: li.full ? blockedFor("LinkedIn", li) : null,
    emailBlocked: em.full ? blockedFor("email", em) : null,
    noSeat: null, action: null,
  };
}

/** A server refusal to connect, in the same words as the page: the seat (409 `seat_required`), the limit (`seat_limit_reached`), or an assign with nothing free. */
export function connectRefusalMessage(code: string | null, serverMessage: string, view: MySeatView, kind: "linkedin" | "email"): string {
  if (code !== "seat_required" && code !== "seat_limit_reached" && code !== "no_seats_available") return serverMessage;
  if (view.known) {
    if (code === "seat_required" && view.noSeat) return view.noSeat;
    if (code === "seat_limit_reached") {
      const blocked = kind === "linkedin" ? view.linkedinBlocked : view.emailBlocked;
      if (blocked) return blocked;
    }
  }
  return serverMessage || ORG_ERROR_COPY[code] || "A seat is needed to connect.";
}

/** One person's seat in the people table. The join of the members list and the seats list. */
export type SeatCell =
  | {
      kind: "assigned";
      /** "Seat assigned" for one seat, "3 seats" for several */
      label: string;
      seats: number;
      counts: string;
      /** owners and admins may change the quantity; the most this person could hold (their seats plus the free ones) */
      change: { max: number } | null;
    }
  | { kind: "assign"; label: string; max: number }
  | { kind: "none-available"; label: string; buy: boolean }
  | { kind: "no-seat" }
  | { kind: "unknown" };

export function seatCell(seats: OrgSeats | null, member: (Pick<OrgSeatMember, "has_seat" | "linkedin_accounts" | "email_accounts"> & { seats?: number }) | null, actor: OrgRole): SeatCell {
  if (!seats || !member) return { kind: "unknown" };
  const held = member.has_seat ? Math.max(1, member.seats ?? 1) : 0;
  if (held > 0) {
    const li = held * seats.limits.linkedin_per_seat;
    const em = held * seats.limits.email_per_seat;
    return {
      kind: "assigned",
      label: held === 1 ? "Seat assigned" : `${held} seats`,
      seats: held,
      counts: `LinkedIn ${member.linkedin_accounts}/${li} · Email ${member.email_accounts}/${em}`,
      change: seats.can_assign ? { max: held + Math.max(0, seats.available) } : null,
    };
  }
  if (!seats.can_assign) return { kind: "no-seat" };
  if (seats.available <= 0) return { kind: "none-available", label: "No seats available", buy: actor === "owner" && seats.can_buy };
  return { kind: "assign", label: "Assign seat", max: Math.max(0, seats.available) };
}

/** The stepper behind "Assign seat" and a holder's chip: how many seats this person gets, and what the pool looks like after. */
export interface SeatStepperModel {
  /** the seats they hold now (0 = none) */
  current: number;
  /** the smallest number the stepper offers: 1 (taking all away is "Unassign seat") */
  min: number;
  /** the most they could hold: their seats plus the free ones */
  max: number;
  /** "3 of 3 seats assigned" after the change */
  afterLine: (chosen: number) => string;
  /** "1 seat available" / "No seats left after this" */
  restLine: (chosen: number) => string;
}

export function seatStepperModel(seats: OrgSeats, member: { seats?: number; has_seat: boolean } | null): SeatStepperModel {
  const current = member?.has_seat ? Math.max(1, member.seats ?? 1) : 0;
  const max = Math.max(1, current + Math.max(0, seats.available));
  const after = (chosen: number) => Math.max(0, seats.assigned - current + chosen);
  return {
    current,
    min: 1,
    max,
    afterLine: (chosen) => `${after(chosen)} of ${seats.purchased} ${seats.purchased === 1 ? "seat" : "seats"} assigned`,
    restLine: (chosen) => {
      const rest = Math.max(0, seats.purchased - after(chosen) - Math.max(0, seats.reserved));
      return rest === 0 ? "No seats left after this" : `${rest} ${rest === 1 ? "seat" : "seats"} still free`;
    },
  };
}

/** The invite dialog's seat line: "Assign a seat (2 available)", or why it cannot be offered. */
export function inviteSeatOption(seats: OrgSeats | null): { show: boolean; disabled: boolean; label: string; note: string | null } {
  if (!seats || !seats.can_assign) return { show: false, disabled: true, label: "", note: null };
  if (seats.available <= 0) return { show: true, disabled: true, label: "Assign a seat (0 available)", note: "No seats available. You can still invite them and assign a seat later." };
  return { show: true, disabled: false, label: `Assign a seat (${seats.available} available)`, note: `${SEAT_EXPLAINER} The seat is reserved until they accept.` };
}

/* ─── workspace switcher and billing ─── */

export interface SwitcherRules {
  /** Show "Add workspace". Only owners and admins; the server refuses everyone else. */
  canAdd: boolean;
  /** Show a quiet "Ask an admin" line instead, so a member never meets a dead end. */
  askAdmin: boolean;
}

/** While the org is not known (loading, an older server, a failed call) the switcher keeps today's behaviour, so nobody is locked out by a UI guess. */
export function switcherRules(org: Pick<OrgSummary, "permissions"> | null | undefined): SwitcherRules {
  if (!org) return { canAdd: true, askAdmin: false };
  const canAdd = org.permissions.can_create_workspace;
  return { canAdd, askAdmin: !canAdd };
}

/** What the Billing page says to someone who cannot manage billing; null means they can. */
export function billingNote(org: Pick<OrgSummary, "permissions" | "billing_owner"> | null): string | null {
  if (!org || org.permissions.can_manage_billing) return null;
  return `Billing is managed by ${displayName(org.billing_owner)}.`;
}

/* ─── words for failures ─── */

/** The words for a failed organization call: known codes first, then the server's own message, then a plain fallback. */
export function orgErrorMessage(err: unknown, fallback = "Something went wrong. Nothing was changed."): string {
  const e = err as { code?: string | null; message?: string } | null;
  if (e?.code && ORG_ERROR_COPY[e.code]) return ORG_ERROR_COPY[e.code]!;
  return e?.message?.trim() || fallback;
}

/** The seat entry of a row in the existing members table. That list has no user id, so it is matched by email unless the API adds one. */
export function seatMemberFor(seats: OrgSeats | null, row: { userId?: string | null; email?: string | null }): OrgSeatMember | null {
  if (!seats) return null;
  const email = row.email?.trim().toLowerCase();
  return seats.members.find((m) => (row.userId && m.user_id === row.userId) || (!!email && m.email?.trim().toLowerCase() === email)) ?? null;
}
