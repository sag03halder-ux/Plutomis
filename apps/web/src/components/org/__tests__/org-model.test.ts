import { describe, expect, it } from "vitest";
import { parseOrgSeats, parseOrgSummary } from "@/lib/api/org-api";
import { billingNote, connectRefusalMessage, displayName, inviteSeatOption, inviteWorkspaceProblem, mySeatView, orgErrorMessage, seatCell, seatMemberFor, seatStepperModel, seatsSummary, switcherRules } from "../org-model";
import { orgFixture, seatsFixture } from "./fixtures";

const seatMember = (over = {}) => ({ user_id: "u-1", name: "Ayush Ojha", email: "Ayush@Example.com", role: "member" as const, has_seat: false, seats: 0, linkedin_accounts: 0, email_accounts: 0, ...over });

describe("seatsSummary (the card on the Members page)", () => {
  it("says unknown, not 0, when the seats are not known", () => {
    expect(seatsSummary(null)).toEqual({ kind: "unknown" });
  });
  it("reads '3 of 5 seats assigned, 2 available'", () => {
    const v = seatsSummary(seatsFixture());
    expect(v).toMatchObject({ kind: "ok", headline: "3 of 5 seats assigned", availability: "2 available", percent: 60 });
  });
  it("counts reserved seats against the bar and says why", () => {
    const v = seatsSummary(seatsFixture({ assigned: 3, reserved: 1, available: 1 }));
    expect(v).toMatchObject({ kind: "ok", percent: 80 });
    expect(v.kind !== "unknown" && v.reservedNote).toContain("1 seat is reserved");
  });
  it("full: 'No seats available', owners get the buy button, others are told who to ask", () => {
    const full = { assigned: 5, available: 0 };
    const asOwner = seatsSummary(seatsFixture({ ...full, can_buy: true }));
    const asAdmin = seatsSummary(seatsFixture({ ...full, can_buy: false, can_assign: true }));
    expect(asOwner).toMatchObject({ kind: "full", availability: "No seats available", buyLabel: "Add seats", askNote: null });
    expect(asAdmin).toMatchObject({ kind: "full", buyLabel: null, askNote: "No seats available. Ask Deepak Thakur to add seats." });
  });
  it("nothing purchased: owners buy, others ask", () => {
    expect(seatsSummary(seatsFixture({ purchased: 0, assigned: 0, available: 0, can_buy: true }))).toMatchObject({ kind: "none", headline: "No seats yet", buyLabel: "Buy seats" });
    expect(seatsSummary(seatsFixture({ purchased: 0, assigned: 0, available: 0 }))).toMatchObject({ kind: "none", askNote: "Your organization has no seats yet. Ask Deepak Thakur to buy seats." });
  });
});

describe("mySeatView (the Accounts page)", () => {
  it("is unknown without a seats answer, so the page keeps today's behaviour", () => {
    expect(mySeatView(null)).toEqual({ known: false });
  });
  it("a member without a seat cannot connect LinkedIn or email and is told who to ask", () => {
    const v = mySeatView(seatsFixture({ my: { has_seat: false } }));
    expect(v).toMatchObject({ known: true, hasSeat: false, line: null });
    if (!v.known) throw new Error("known");
    expect(v.noSeat).toBe("You do not have a seat. Ask Deepak Thakur to assign one.");
    expect(v.linkedinBlocked).toBe(v.noSeat);
    expect(v.emailBlocked).toBe(v.noSeat);
    expect(v.action).toEqual({ kind: "ask", text: "Ask Deepak Thakur to assign one." });
  });
  it("an admin without a seat is sent to the Members page to assign one to themselves", () => {
    const v = mySeatView(seatsFixture({ can_assign: true, my: { has_seat: false } }));
    if (!v.known) throw new Error("known");
    expect(v.noSeat).toBe("You do not have a seat. Assign one to yourself in Organization.");
    expect(v.action).toEqual({ kind: "assign", label: "Open Organization" });
  });
  it("an owner with nothing purchased buys; anyone else asks", () => {
    const owner = mySeatView(seatsFixture({ purchased: 0, assigned: 0, available: 0, can_buy: true, can_assign: true, my: { has_seat: false } }));
    const other = mySeatView(seatsFixture({ purchased: 0, assigned: 0, available: 0, my: { has_seat: false } }));
    if (!owner.known || !other.known) throw new Error("known");
    expect(owner.action).toEqual({ kind: "buy", label: "Buy seats" });
    expect(other.noSeat).toBe("Your organization has no seats yet. Ask Deepak Thakur to buy seats.");
  });
  it("a seat holder sees both counters against the limits", () => {
    const v = mySeatView(seatsFixture());
    if (!v.known) throw new Error("known");
    expect(v.line).toBe("LinkedIn 0 of 1, Email 0 of 1 on your seat");
    expect(v.linkedinBlocked).toBeNull();
    expect(v.emailBlocked).toBeNull();
  });
  it("LinkedIn full but email free: only LinkedIn is held back", () => {
    const v = mySeatView(seatsFixture({ my: { linkedin_used: 1, email_used: 0 } }));
    if (!v.known) throw new Error("known");
    expect(v.linkedinBlocked).toBe("Your seat already has its LinkedIn account (1 of 1). Disconnect one to connect another.");
    expect(v.emailBlocked).toBeNull();
  });
  it("email full but LinkedIn free: only email is held back", () => {
    const v = mySeatView(seatsFixture({ my: { linkedin_used: 0, email_used: 1 } }));
    if (!v.known) throw new Error("known");
    expect(v.linkedinBlocked).toBeNull();
    expect(v.emailBlocked).toBe("Your seat already has its email account (1 of 1). Disconnect one to connect another.");
  });
  it("uses the server's limits, which are numbers (never unlimited)", () => {
    const v = mySeatView(seatsFixture({ limits: { linkedin_per_seat: 3, email_per_seat: 2 }, my: { linkedin_used: 2, email_used: 2 } }));
    if (!v.known) throw new Error("known");
    expect(v.line).toBe("LinkedIn 2 of 3, Email 2 of 2 on your seat");
    expect(v.linkedinBlocked).toBeNull();
    expect(v.emailBlocked).not.toBeNull();
  });
});

describe("connectRefusalMessage (409 from the server, in the page's words)", () => {
  const noSeat = mySeatView(seatsFixture({ my: { has_seat: false } }));
  const liFull = mySeatView(seatsFixture({ my: { linkedin_used: 1 } }));
  it("seat_required says the same as the banner", () => {
    expect(connectRefusalMessage("seat_required", "x", noSeat, "linkedin")).toBe("You do not have a seat. Ask Deepak Thakur to assign one.");
  });
  it("seat_limit_reached names the kind that is full", () => {
    expect(connectRefusalMessage("seat_limit_reached", "x", liFull, "linkedin")).toContain("LinkedIn account (1 of 1)");
  });
  it("falls back to the server's message for the rest", () => {
    expect(connectRefusalMessage("something_else", "Nope", liFull, "linkedin")).toBe("Nope");
    expect(connectRefusalMessage("no_seats_available", "No seats left.", { known: false }, "email")).toBe("No seats left.");
  });
});

describe("the people table", () => {
  it("assigned: a chip with what is connected", () => {
    const seats = seatsFixture({ can_assign: true });
    expect(seatCell(seats, seatMember({ has_seat: true, seats: 1, linkedin_accounts: 1 }), "owner")).toEqual({
      kind: "assigned", label: "Seat assigned", seats: 1, counts: "LinkedIn 1/1 · Email 0/1", change: { max: 3 },
    });
  });
  it("a holder of several seats: the chip says how many and the counts are against all of them", () => {
    const seats = seatsFixture({ can_assign: true, purchased: 3, assigned: 3, available: 0, limits: { linkedin_per_seat: 1, email_per_seat: 1 } });
    expect(seatCell(seats, seatMember({ has_seat: true, seats: 3, linkedin_accounts: 1, email_accounts: 0 }), "owner")).toEqual({
      kind: "assigned", label: "3 seats", seats: 3, counts: "LinkedIn 1/3 · Email 0/3", change: { max: 3 },
    });
    // someone who cannot assign sees the chip without a way to change it
    const asMember = seatCell({ ...seats, can_assign: false }, seatMember({ has_seat: true, seats: 3 }), "member");
    expect(asMember).toMatchObject({ kind: "assigned", label: "3 seats", change: null });
  });
  it("no seat and seats free: an Assign seat button for owner and admin", () => {
    expect(seatCell(seatsFixture({ can_assign: true }), seatMember(), "admin")).toEqual({ kind: "assign", label: "Assign seat", max: 2 });
  });
  it("no seat and none free: disabled 'No seats available', Buy seats only for the owner", () => {
    const seats = seatsFixture({ can_assign: true, available: 0, assigned: 5, can_buy: true });
    expect(seatCell(seats, seatMember(), "owner")).toEqual({ kind: "none-available", label: "No seats available", buy: true });
    expect(seatCell({ ...seats, can_buy: false }, seatMember(), "admin")).toEqual({ kind: "none-available", label: "No seats available", buy: false });
  });
  it("someone who cannot assign sees a plain 'no seat'", () => {
    expect(seatCell(seatsFixture(), seatMember(), "member")).toEqual({ kind: "no-seat" });
  });
  it("matches a row to its seat by email, ignoring case, or by user id", () => {
    const seats = seatsFixture({ can_assign: true, members: [seatMember()] });
    expect(seatMemberFor(seats, { email: "ayush@example.com" })?.user_id).toBe("u-1");
    expect(seatMemberFor(seats, { userId: "u-1", email: null })?.user_id).toBe("u-1");
    expect(seatMemberFor(seats, { email: "other@example.com" })).toBeNull();
    expect(seatMemberFor(null, { email: "ayush@example.com" })).toBeNull();
  });
});

describe("the invite dialog", () => {
  it("offers 'Assign a seat (N available)' to people who can assign", () => {
    expect(inviteSeatOption(seatsFixture({ can_assign: true }))).toMatchObject({ show: true, disabled: false, label: "Assign a seat (2 available)" });
  });
  it("disables it with no seats available, and says the invite can still go out", () => {
    const o = inviteSeatOption(seatsFixture({ can_assign: true, available: 0, assigned: 5 }));
    expect(o).toMatchObject({ show: true, disabled: true, label: "Assign a seat (0 available)" });
    expect(o.note).toContain("No seats available");
  });
  it("does not show at all to people who cannot assign, or without seats data", () => {
    expect(inviteSeatOption(seatsFixture()).show).toBe(false);
    expect(inviteSeatOption(null).show).toBe(false);
  });
  it("a member needs an existing workspace; an admin does not", () => {
    expect(inviteWorkspaceProblem("member", [], ["w1"])).toBe("Choose at least one workspace for a member.");
    expect(inviteWorkspaceProblem("member", ["gone"], ["w1"])).toBe("Choose at least one workspace for a member.");
    expect(inviteWorkspaceProblem("member", [], [])).toBe("Create a workspace first, then invite your team to it.");
    expect(inviteWorkspaceProblem("member", ["w1"], ["w1"])).toBeNull();
    expect(inviteWorkspaceProblem("admin", [], ["w1"])).toBeNull();
  });
});

describe("workspace switcher and billing", () => {
  it("only owners and admins get Add workspace; members get 'ask an admin'", () => {
    expect(switcherRules(orgFixture("owner"))).toEqual({ canAdd: true, askAdmin: false });
    expect(switcherRules(orgFixture("admin"))).toEqual({ canAdd: true, askAdmin: false });
    expect(switcherRules(orgFixture("member"))).toEqual({ canAdd: false, askAdmin: true });
  });
  it("keeps today's behaviour while the organization is not known", () => {
    expect(switcherRules(null)).toEqual({ canAdd: true, askAdmin: false });
    expect(switcherRules(undefined)).toEqual({ canAdd: true, askAdmin: false });
  });
  it("billing is the owner's: others get a short note naming the billing owner", () => {
    expect(billingNote(orgFixture("owner"))).toBeNull();
    expect(billingNote(orgFixture("admin"))).toBe("Billing is managed by Deepak Thakur.");
    expect(billingNote(orgFixture("member"))).toBe("Billing is managed by Deepak Thakur.");
    expect(billingNote(null)).toBeNull();
  });
});

describe("words and parsers", () => {
  it("names a person by name, then email, then the fallback", () => {
    expect(displayName({ name: "Ann", email: "a@x.com" })).toBe("Ann");
    expect(displayName({ name: " ", email: "a@x.com" })).toBe("a@x.com");
    expect(displayName(null)).toBe("the billing owner");
  });
  it("knows the server codes", () => {
    expect(orgErrorMessage({ code: "no_seats_available", message: "x" })).toContain("No seats available");
    expect(orgErrorMessage({ code: "seat_required", message: "x" })).toBe("You do not have a seat. Ask an admin to assign one.");
    expect(orgErrorMessage({ code: "weird", message: "Plain words" })).toBe("Plain words");
    expect(orgErrorMessage(null)).toBe("Something went wrong. Nothing was changed.");
  });
  it("parses the seats payload, with or without a data envelope, and refuses what is not seats", () => {
    const raw = { purchased: 3, assigned: 1, reserved: 1, available: 1, can_buy: true, can_assign: true, limits: { linkedin_per_seat: 1, email_per_seat: 1 }, my_seat: { has_seat: true, linkedin_used: 1, email_used: 0 }, members: [{ user_id: "u", email: "a@x.com", role: "member", has_seat: true, linkedin_accounts: 1, email_accounts: 0 }], orphaned_accounts: [{ id: "a1", kind: "email", name: "x@y.com", workspace_name: "Sales" }] };
    for (const wrapped of [raw, { success: true, data: raw }]) {
      const p = parseOrgSeats(wrapped);
      expect(p).toMatchObject({ purchased: 3, assigned: 1, reserved: 1, available: 1, can_buy: true, can_assign: true });
      expect(p?.members[0]?.has_seat).toBe(true);
      expect(p?.orphaned_accounts[0]).toMatchObject({ kind: "email", workspace_name: "Sales" });
    }
    // the old pool shape, a profile and an error page are not seats: the screens fall back instead of guessing
    expect(parseOrgSeats({ seats: 3, used: 1 })).toBeNull();
    expect(parseOrgSeats({ success: true, data: { active_seats: 3 } })).toBeNull();
    expect(parseOrgSeats(null)).toBeNull();
  });
  it("limits are always numbers of at least 1", () => {
    const p = parseOrgSeats({ purchased: 1, my_seat: {}, limits: { linkedin_per_seat: null, email_per_seat: 0 } });
    expect(p?.limits).toEqual({ linkedin_per_seat: 1, email_per_seat: 1 });
  });
  it("parses the organization and derives can_assign_seats for owners and admins", () => {
    const o = parseOrgSummary({ id: "o", name: "Acme", role: "admin", owner: { user_id: "u1" }, permissions: { can_manage_members: true } });
    expect(o).toMatchObject({ id: "o", role: "admin", plan: "free" });
    expect(o?.permissions.can_assign_seats).toBe(true);
    expect(parseOrgSummary({ id: "o", role: "member", permissions: {} })?.permissions.can_assign_seats).toBe(false);
    expect(parseOrgSummary({ success: true, data: { id: "o", role: "owner", plan: "whitelabel" } })?.plan).toBe("whitelabel");
    expect(parseOrgSummary({ id: "o", role: "nobody" })).toBeNull();
  });
});


describe("the seat stepper", () => {
  it("goes from 1 to the free seats plus the person's own, and shows the pool after the change", () => {
    const seats = seatsFixture({ purchased: 3, assigned: 1, available: 2, can_assign: true });
    const none = seatStepperModel(seats, null);
    expect([none.current, none.min, none.max]).toEqual([0, 1, 2]); // only the 2 free seats can be given
    expect(none.afterLine(2)).toBe("3 of 3 seats assigned");
    expect(none.restLine(2)).toBe("No seats left after this");
    expect(none.restLine(1)).toBe("1 seat still free");
    const holder = seatStepperModel(seatsFixture({ purchased: 3, assigned: 3, available: 0, can_assign: true }), { has_seat: true, seats: 3 });
    expect([holder.current, holder.max]).toEqual([3, 3]);
    expect(holder.afterLine(1)).toBe("1 of 3 seats assigned");
    expect(holder.restLine(1)).toBe("2 seats still free");
  });
  it("seats reserved by pending invitations are not offered", () => {
    const seats = seatsFixture({ purchased: 3, assigned: 1, reserved: 1, available: 1, can_assign: true });
    expect(seatStepperModel(seats, null).max).toBe(1);
    expect(seatStepperModel(seats, null).restLine(1)).toBe("No seats left after this");
  });
});
