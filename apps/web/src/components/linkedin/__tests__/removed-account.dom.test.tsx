// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { installDomStubs } from "../../leads/__tests__/setup";

const h = vi.hoisted(() => ({ getMessages: vi.fn(), accounts: { data: [] as any[], isLoading: false } }));
vi.mock("@/lib/api/conversations-api", () => ({ conversationsApi: { getMessages: h.getMessages } }));
vi.mock("@/hooks/useInbox", () => ({ useLinkedInAccounts: () => h.accounts }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import { LeadConversation } from "@/components/leads/lead-detail-parts";
import { LINKEDIN_ACCOUNT_REMOVED, isAccountRemoved, readApiError } from "@/lib/api/account-removed";

installDomStubs();
afterEach(cleanup);

const LEAD = { id: "lead-1", chat_id: "chat-1", assigned_account_id: "dead-acc" };
const removedError = { data: null, error: { message: "The LinkedIn account for this conversation was removed. Choose another account to continue.", code: LINKEDIN_ACCOUNT_REMOVED } };

beforeEach(() => {
  vi.clearAllMocks();
  h.accounts = { data: [{ id: "acc-2", name: "Main profile", status: "active" }, { id: "acc-3", name: "Broken", status: "disconnected" }], isLoading: false };
});

const open = () => render(<MemoryRouter><LeadConversation lead={LEAD} active /></MemoryRouter>);

describe("error codes", () => {
  it("reads a code from an object error and none from a plain string", () => {
    expect(readApiError({ error: { code: LINKEDIN_ACCOUNT_REMOVED, message: "m" } })).toEqual({ message: "m", code: LINKEDIN_ACCOUNT_REMOVED });
    expect(readApiError({ error: "plain" })).toEqual({ message: "plain" });
    expect(isAccountRemoved({ code: LINKEDIN_ACCOUNT_REMOVED })).toBe(true);
    expect(isAccountRemoved({ code: "not_found" })).toBe(false);
    expect(isAccountRemoved(null)).toBe(false);
  });
});

describe("lead conversation with a removed account", () => {
  it("asks the person to choose an account instead of showing a raw error with Retry, and reads through the chosen one", async () => {
    h.getMessages.mockResolvedValueOnce(removedError).mockResolvedValueOnce({ data: { items: [{ id: "m1", text: "Hello there", timestamp: "2026-01-01T10:00:00Z", is_sender: false }] }, error: null });
    open();
    expect(await screen.findByText("The LinkedIn account for this conversation was removed")).toBeTruthy();
    expect(screen.queryByText("Retry")).toBeNull();
    expect(screen.queryByText(/not found/i)).toBeNull();
    // only an active account can be chosen, and the button waits for a choice
    const button = screen.getByRole("button", { name: "Load with this account" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await userEvent.click(screen.getByRole("combobox", { name: "LinkedIn account" }));
    expect(screen.queryByRole("option", { name: "Broken" })).toBeNull();
    await userEvent.click(await screen.findByRole("option", { name: "Main profile" }));
    await userEvent.click(screen.getByRole("button", { name: "Load with this account" }));
    expect(await screen.findByText("Hello there")).toBeTruthy();
    expect(h.getMessages).toHaveBeenLastCalledWith({ chat_id: "chat-1", account_id: "acc-2", limit: 50, lead_id: "lead-1" });
    expect(screen.getByText(/Read through another LinkedIn account/)).toBeTruthy();
  });

  it("offers to connect an account when there is no usable one", async () => {
    h.accounts = { data: [], isLoading: false };
    h.getMessages.mockResolvedValue(removedError);
    open();
    expect((await screen.findByRole("link", { name: "Connect a LinkedIn account" })).getAttribute("href")).toBe("/accounts");
  });

  it("any other error keeps the plain message with Retry", async () => {
    h.getMessages.mockResolvedValue({ data: null, error: { message: "Messages could not be loaded from LinkedIn right now." } });
    open();
    expect(await screen.findByText("The conversation did not load")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy());
  });
});
