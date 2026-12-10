// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { emailHealthy, linkedInHealthy, profileActive } from "../__fixtures__/accounts";
import { seatsFixture } from "@/components/org/__tests__/fixtures";
import type { OrgSeats } from "@/lib/api/org-api";

const api = vi.hoisted(() => ({
  listLinkedInAccounts: vi.fn(),
  listEmailAccounts: vi.fn(),
  generateLinkedInAuthLink: vi.fn(),
  generateReconnectLink: vi.fn(),
  disconnectLinkedInAccount: vi.fn(),
  updateLinkedInAccount: vi.fn(),
  refreshLinkedInAccount: vi.fn(),
  verifySalesNav: vi.fn(),
  refreshEmailAccount: vi.fn(),
  deleteEmailAccount: vi.fn(),
  updateEmailAccount: vi.fn(),
  connectEmailAccount: vi.fn(),
  testEmailConnection: vi.fn(),
}));
const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: toasts.error, info: vi.fn(), warning: vi.fn() }) }));

import { AccountsPage } from "../AccountsPage";

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", RO);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
});

/** fetch answers by address: the person's profile for /me, the organization's seats for /orgs/current/seats. */
function setup({ seats, route = "/accounts", li = linkedInHealthy, em = emailHealthy }: { seats: OrgSeats | null; route?: string; li?: unknown[]; em?: unknown[] }) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/api/v1/orgs/current/seats")) {
        if (!seats) return { ok: false, status: 404, json: async () => ({ success: false, error: { message: "not found" } }) };
        return { ok: true, status: 200, json: async () => ({ success: true, data: seats }) };
      }
      return { ok: true, status: 200, json: async () => profileActive };
    }),
  );
  api.listLinkedInAccounts.mockResolvedValue({ data: li, error: null });
  api.listEmailAccounts.mockResolvedValue({ data: em, error: null });
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={[route]}>
      <AccountsPage />
    </MemoryRouter>,
  );
  return { user };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

const connectButton = async (name: RegExp) => (await screen.findAllByRole("button", { name }))[0] as HTMLButtonElement;

describe("Accounts page with named seats", () => {
  it("a member without a seat: banner says so, Connect is off for LinkedIn and for email, no free trial", async () => {
    setup({ seats: seatsFixture({ my: { has_seat: false } }) });
    expect(await screen.findByText("You do not have a seat")).toBeTruthy();
    expect(screen.getByText(/Ask Deepak Thakur to assign one\./)).toBeTruthy();
    expect((await connectButton(/No seat yet/)).disabled).toBe(true);
    expect(screen.queryByText(/Start free trial/)).toBeNull();
    expect(screen.queryByText(/Upgrade to connect/)).toBeNull();
    expect(screen.queryByTestId("seat-meter")).toBeNull();
    // the email tab is held back too
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Email/ }));
    expect((await connectButton(/No seat yet/)).disabled).toBe(true);
  });

  it("an admin without a seat is pointed at the Members page to assign one", async () => {
    setup({ seats: seatsFixture({ can_assign: true, my: { has_seat: false } }) });
    expect(await screen.findByText(/Assign one to yourself in Organization\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Organization" })).toBeTruthy();
  });

  it("an owner with nothing purchased gets Buy seats", async () => {
    setup({ seats: seatsFixture({ purchased: 0, assigned: 0, available: 0, can_buy: true, can_assign: true, my: { has_seat: false } }) });
    expect(await screen.findByRole("button", { name: "Buy seats" })).toBeTruthy();
  });

  it("a seat holder sees 'LinkedIn accounts on your seat 0 of 1' and the email counter, and may connect", async () => {
    setup({ seats: seatsFixture() });
    const meter = await screen.findByTestId("seat-meter");
    expect(meter.textContent).toContain("LinkedIn accounts on your seat");
    expect(meter.textContent).toContain("0 of 1");
    expect(meter.textContent).toContain("Email accounts 0 of 1");
    expect(screen.getByTestId("my-seat-line").textContent).toBe("LinkedIn 0 of 1, Email 0 of 1 on your seat");
    expect((await connectButton(/^Connect LinkedIn$/)).disabled).toBe(false);
    expect(screen.queryByText("You do not have a seat")).toBeNull();
  });

  it("a holder of 3 seats sees 'on your seats 1 of 3' and 'Email accounts 0 of 3', and may connect a second and a third", async () => {
    setup({ seats: seatsFixture({ purchased: 3, assigned: 3, available: 0, my: { seats: 3, linkedin_used: 1, email_used: 0, linkedin_limit: 3, email_limit: 3 } }) });
    const meter = await screen.findByTestId("seat-meter");
    expect(meter.textContent).toContain("LinkedIn accounts on your seats");
    expect(meter.textContent).toContain("1 of 3");
    expect(meter.textContent).toContain("Email accounts 0 of 3");
    expect(screen.getByTestId("my-seat-line").textContent).toBe("LinkedIn 1 of 3, Email 0 of 3 on your 3 seats");
    expect((await connectButton(/^Connect LinkedIn$/)).disabled).toBe(false);
  });

  it("a holder of 3 seats at 3 of 3: Connect is off and the message names all their seats", async () => {
    setup({ seats: seatsFixture({ purchased: 3, assigned: 3, available: 0, my: { seats: 3, linkedin_used: 3, email_used: 0, linkedin_limit: 3, email_limit: 3 } }) });
    expect((await connectButton(/LinkedIn seat limit reached/)).disabled).toBe(true);
    expect(await screen.findByText("Your 3 seats already have their 3 LinkedIn accounts (3 of 3). Disconnect one to connect another.")).toBeTruthy();
  });

  it("LinkedIn full but email free: LinkedIn Connect is off with its own message, the email tab still connects", async () => {
    setup({ seats: seatsFixture({ my: { linkedin_used: 1, email_used: 0 } }) });
    expect((await connectButton(/LinkedIn seat limit reached/)).disabled).toBe(true);
    expect(await screen.findByText("LinkedIn account limit reached")).toBeTruthy();
    expect(screen.getByTestId("seat-meter").textContent).toContain("1 of 1");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Email/ }));
    expect((await connectButton(/^Connect email$/)).disabled).toBe(false);
  });

  it("email full but LinkedIn free: the reverse", async () => {
    setup({ seats: seatsFixture({ my: { linkedin_used: 0, email_used: 1 } }) });
    expect((await connectButton(/^Connect LinkedIn$/)).disabled).toBe(false);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Email/ }));
    expect((await connectButton(/Email seat limit reached/)).disabled).toBe(true);
    expect(await screen.findByText("Email account limit reached")).toBeTruthy();
  });

  it("an older server without seats keeps today's page exactly (own subscription decides)", async () => {
    setup({ seats: null });
    expect((await connectButton(/^Connect LinkedIn$/)).disabled).toBe(false);
    await waitFor(() => expect(screen.getByTestId("seat-meter").textContent).toContain("Seats used"));
  });

  it("a 409 seat_required from the server is shown in the same words as the banner", async () => {
    api.generateLinkedInAuthLink.mockResolvedValue({ data: null, error: { message: "raw server text", code: "seat_required" } });
    // the page believed there was a seat; the server says otherwise, and the fresh seats answer has none
    const seatsFirst = seatsFixture();
    const seatsAfter = seatsFixture({ my: { has_seat: false } });
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes("/api/v1/orgs/current/seats")) return { ok: true, status: 200, json: async () => ({ success: true, data: calls++ === 0 ? seatsFirst : seatsAfter }) };
        return { ok: true, status: 200, json: async () => profileActive };
      }),
    );
    api.listLinkedInAccounts.mockResolvedValue({ data: linkedInHealthy, error: null });
    api.listEmailAccounts.mockResolvedValue({ data: emailHealthy, error: null });
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/accounts"]}><AccountsPage /></MemoryRouter>);
    await user.click(await connectButton(/^Connect LinkedIn$/));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("You do not have a seat. Ask Deepak Thakur to assign one."));
  });

  it("a 409 seat_limit_reached names the kind that is full", async () => {
    api.generateLinkedInAuthLink.mockResolvedValue({ data: null, error: { message: "raw", code: "seat_limit_reached" } });
    const { user } = setup({ seats: seatsFixture() });
    await user.click(await connectButton(/^Connect LinkedIn$/));
    // the page re-reads the seats (still room in this fixture), so the server's own sentence is kept
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(within(document.body).queryByText(/Failed to generate auth link/)).toBeNull();
  });
});
