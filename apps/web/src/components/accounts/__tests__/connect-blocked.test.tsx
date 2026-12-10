// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { emailHealthy, linkedInHealthy, profileActive } from "../__fixtures__/accounts";

const api = vi.hoisted(() => ({
  listLinkedInAccounts: vi.fn(),
  listEmailAccounts: vi.fn(),
  getLinkedInConnectResult: vi.fn(),
  dismissLinkedInConnectResult: vi.fn(),
  generateLinkedInAuthLink: vi.fn(),
  getLinkedInAccountUsage: vi.fn(),
}));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

import { AccountsPage } from "../AccountsPage";
import { ConnectBlockedNotice, LINKEDIN_CLAIMED_MESSAGE, LINKEDIN_OTHER_WORKSPACE_MESSAGE } from "../ConnectBlockedNotice";
import UnipileCallbackPage from "@/pages/UnipileCallback";

const OTHER = { id: "b-2", blocked_at: new Date().toISOString(), code: "linkedin_in_other_workspace", message: LINKEDIN_OTHER_WORKSPACE_MESSAGE };
const BLOCKED = { id: "b-1", blocked_at: new Date().toISOString(), code: "linkedin_identity_claimed", message: LINKEDIN_CLAIMED_MESSAGE };

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", RO);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }));
});
beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the message", () => {
  it("says the account belongs to a different Plutomis account, names nobody, and has no em dash", () => {
    render(<ConnectBlockedNotice />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("This LinkedIn account is already connected to a different Plutomis account, so it can't be connected here.");
    expect(alert.textContent).toContain("If it is yours, sign in to the account you used first, or contact support.");
    expect(alert.textContent).not.toMatch(/[—–]/);
    expect(alert.textContent).not.toMatch(/@/);
  });
});

describe("the other-workspace message", () => {
  it("says the account is in another of the person's workspaces and how to use it here, names nothing, has no em dash and no move button", () => {
    render(<ConnectBlockedNotice code="linkedin_in_other_workspace" />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("This LinkedIn account is already connected in another of your workspaces.");
    expect(alert.textContent).toContain("To use it here, open that workspace, go to Accounts and move it, or remove it there first.");
    expect(alert.textContent).not.toContain("different Plutomis account");
    expect(alert.textContent).not.toMatch(/[—–]/);
    expect(screen.queryByRole("button", { name: /move/i })).toBeNull();
  });
});

describe("the Accounts page", () => {
  function setup(blocked: unknown, route = "/accounts") {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => profileActive }));
    api.listLinkedInAccounts.mockResolvedValue({ data: linkedInHealthy, error: null });
    api.listEmailAccounts.mockResolvedValue({ data: emailHealthy, error: null });
    api.getLinkedInConnectResult.mockResolvedValue({ data: { blocked }, error: null });
    api.dismissLinkedInConnectResult.mockResolvedValue({ data: { success: true }, error: null });
    api.getLinkedInAccountUsage.mockResolvedValue({ data: null, error: null });
    render(
      <MemoryRouter initialEntries={[route]}>
        <AccountsPage />
      </MemoryRouter>,
    );
  }

  it("shows the notice when the last connect was refused, and Dismiss tells the server and hides it", async () => {
    setup(BLOCKED);
    const alert = await screen.findByRole("alert", { name: /could not be connected/i });
    expect(alert.textContent).toContain(LINKEDIN_CLAIMED_MESSAGE);
    await userEvent.setup().click(screen.getByRole("button", { name: "Dismiss" }));
    expect(api.dismissLinkedInConnectResult).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("alert", { name: /could not be connected/i })).toBeNull());
  });

  it("shows the other-workspace words, not the different-account words, when that was the reason", async () => {
    setup(OTHER);
    const alert = await screen.findByRole("alert", { name: /could not be connected/i });
    expect(alert.textContent).toContain(LINKEDIN_OTHER_WORKSPACE_MESSAGE);
    expect(alert.textContent).not.toContain(LINKEDIN_CLAIMED_MESSAGE);
    expect(api.generateLinkedInAuthLink).not.toHaveBeenCalled();
  });

  it("shows nothing when no connect was refused", async () => {
    setup(null);
    await waitFor(() => expect(api.getLinkedInConnectResult).toHaveBeenCalled());
    expect(screen.queryByRole("alert", { name: /could not be connected/i })).toBeNull();
  });

  it("never connects or dismisses by itself", async () => {
    setup(BLOCKED);
    await screen.findByRole("alert", { name: /could not be connected/i });
    expect(api.generateLinkedInAuthLink).not.toHaveBeenCalled();
    expect(api.dismissLinkedInConnectResult).not.toHaveBeenCalled();
  });
});

describe("the page the person returns to after LinkedIn", () => {
  it("shows the message when the server refuses the callback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, json: async () => ({ success: false, error: { code: "linkedin_identity_claimed", message: LINKEDIN_CLAIMED_MESSAGE } }) }),
    );
    render(
      <MemoryRouter initialEntries={["/UnipileCallback?status=success&account_id=acc-1&user_id=user-1&workspace_id=ws-1"]}>
        <UnipileCallbackPage />
      </MemoryRouter>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(LINKEDIN_CLAIMED_MESSAGE);
    expect(screen.getByText("Can't connect this LinkedIn account")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Accounts" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[—–]/);
  });

  it("shows the other-workspace message when the server answers linkedin_in_other_workspace, with no move action", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, json: async () => ({ success: false, error: { code: "linkedin_in_other_workspace", message: LINKEDIN_OTHER_WORKSPACE_MESSAGE } }) }),
    );
    render(
      <MemoryRouter initialEntries={["/UnipileCallback?status=success&account_id=acc-1&user_id=user-1&workspace_id=ws-1"]}>
        <UnipileCallbackPage />
      </MemoryRouter>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(LINKEDIN_OTHER_WORKSPACE_MESSAGE);
    expect(alert.textContent).not.toContain("different Plutomis account");
    expect(screen.getByRole("button", { name: "Back to Accounts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /move/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/[—–]/);
  });
});
