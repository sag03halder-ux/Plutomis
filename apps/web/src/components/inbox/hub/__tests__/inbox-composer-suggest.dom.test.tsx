// @vitest-environment jsdom
/**
 * "Suggest" in the inbox composer: the drafts come back as chips (never sent), and every failure is said in the box with a sentence a person can act on.
 * The old code swallowed the rejection, so a conversation with no usable LinkedIn account showed nothing at all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useBooking", () => ({ useMeetingTypes: () => ({ data: [], isLoading: false }) }));
vi.mock("@/hooks/useInbox", () => ({ apiMessage: (e: any) => String(e?.message ?? e) }));
vi.mock("@/lib/api/booking-api", () => ({ bookingApi: {} }));
vi.mock("@/lib/api/templates-api", () => ({ templatesApi: { list: vi.fn().mockResolvedValue({ data: [] }) } }));

import { InboxComposer } from "@/components/inbox/hub/InboxComposer";

const mount = (onSuggest: () => Promise<any>, onChange = vi.fn()) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <InboxComposer value="" onChange={onChange} onSend={vi.fn()} sending={false} sendingAs="Sam" disabled={false} disabledReason="" leadId="lead-1" onSuggest={onSuggest} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

afterEach(cleanup);

describe("Suggest in the composer", () => {
  it("shows the three drafts as chips and puts the chosen one in the box without sending", async () => {
    const onSend = vi.fn();
    const onChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <InboxComposer value="" onChange={onChange} onSend={onSend} sending={false} sendingAs="Sam" disabled={false} disabledReason="" leadId="lead-1" onSuggest={async () => [{ id: "s1", label: "Short", text: "Thursday works." }]} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: /suggest/i }));
    await userEvent.click(await screen.findByText("Thursday works."));
    expect(onChange).toHaveBeenCalledWith("Thursday works.");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("says why when the conversation has no usable LinkedIn account, with a way to fix it", async () => {
    const err = Object.assign(new Error("This conversation is not linked to a LinkedIn account yet. Connect the account it came from under Accounts, then try again."), { status: 422, code: "no_account" });
    mount(async () => { throw err; });
    await userEvent.click(screen.getByRole("button", { name: /suggest/i }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("under Accounts");
    expect(screen.getByRole("link", { name: "Open Accounts" }).getAttribute("href")).toBe("/accounts");
  });

  it("never shows a bare status code, and says so when nothing came back", async () => {
    mount(async () => { throw Object.assign(new Error("Request failed (500)"), { status: 500, code: null }); });
    await userEvent.click(screen.getByRole("button", { name: /suggest/i }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toMatch(/\b500\b/);
    expect(alert.textContent).toContain("Try again in a moment");
    cleanup();
    mount(async () => []);
    await userEvent.click(screen.getByRole("button", { name: /suggest/i }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("No reply ideas"));
  });
});
