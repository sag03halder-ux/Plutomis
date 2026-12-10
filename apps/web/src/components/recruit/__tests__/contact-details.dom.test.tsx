// @vitest-environment jsdom
/**
 * Contact details in the candidate panel: each value says where it came from, viewers only read, a bad email blocks Save, Save sends the list with one
 * primary, and "Remove contact details" asks first and is only offered when allowed. The API is a recorder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ contacts: vi.fn(), setContacts: vi.fn(), removeContacts: vi.fn() }));
vi.mock("@/lib/api/recruit-agency-api", async (orig) => ({ ...(await orig<any>()), agencyApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/components/recruit/agency/agency-hooks", () => ({ useMemberNames: () => ({ nameOf: (id: string | null) => (id === "u2" ? "Jordan Lee" : "You"), me: "u1", members: [] }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ContactDetails, emailProblem, phoneProblem, sourceText } from "@/components/recruit/agency/ContactDetails";

const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const data = (over: Record<string, unknown> = {}) => ({
  emails: [{ value: "robin@work.example", source: "manual", primary: true, at: day(2), by: "u2" }, { value: "robin@gmail.example", source: "linkedin", primary: false, at: day(5), by: null }],
  phones: [{ value: "+49 30 1234 5678", source: "reply", primary: true, at: day(1), by: null }],
  removed: null, can_edit: true, can_remove: true, leads: 2, ...over,
});
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ContactDetails owner={{ kind: "candidates", id: "c1" }} /></QueryClientProvider>);
beforeEach(() => { api.contacts.mockReset(); api.setContacts.mockReset(); api.removeContacts.mockReset(); });
afterEach(cleanup);

describe("contact details", () => {
  it("words and checks", () => {
    expect(sourceText({ value: "a", source: "manual", primary: true, at: null, by: "u2" }, () => "Jordan Lee")).toBe("Typed by Jordan Lee");
    expect(sourceText({ value: "a", source: "reply", primary: true, at: null, by: null }, () => "")).toBe("Confirmed by the candidate in a reply");
    expect(emailProblem("a@b.co")).toBeNull();
    expect(emailProblem("a@b")).toBeTruthy();
    expect(phoneProblem("+49 30 1234")).toBeNull();
    expect(phoneProblem("12")).toBeTruthy();
  });

  it("shows each value with where it came from; a viewer gets no Edit and no Remove", async () => {
    api.contacts.mockResolvedValue(data({ can_edit: false, can_remove: false }));
    show();
    expect(await screen.findByText("robin@work.example")).toBeTruthy();
    expect(screen.getByText(/Typed by Jordan Lee/)).toBeTruthy();
    expect(screen.getByText(/From LinkedIn/)).toBeTruthy();
    expect(screen.getByText(/Confirmed by the candidate in a reply/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove contact details/ })).toBeNull();
  });

  it("a bad email blocks Save; Save sends the list with one primary", async () => {
    api.contacts.mockResolvedValue(data());
    api.setContacts.mockResolvedValue(data());
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Edit/ }));
    const second = screen.getByRole("textbox", { name: "Email 2" });
    await userEvent.clear(second);
    await userEvent.type(second, "not-an-email");
    expect(screen.getByText("Check this email address")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.clear(second);
    await userEvent.type(second, "robin@new.example");
    await userEvent.click(screen.getAllByRole("radio", { name: "Primary" })[1]);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.setContacts).toHaveBeenCalled());
    expect(api.setContacts.mock.calls[0]).toEqual([{ kind: "candidates", id: "c1" }, { emails: [{ value: "robin@work.example", primary: false }, { value: "robin@new.example", primary: true }], phones: [{ value: "+49 30 1234 5678", primary: true }] }]);
  }, 30_000);

  it("Remove asks first, then calls remove", async () => {
    api.contacts.mockResolvedValue(data());
    api.removeContacts.mockResolvedValue(data({ emails: [], phones: [], removed: { at: day(0), by: "u1" } }));
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Remove contact details/ }));
    expect(api.removeContacts).not.toHaveBeenCalled();
    expect(await screen.findByText(/deleted everywhere in this workspace/)).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Remove contact details" });
    await userEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(api.removeContacts).toHaveBeenCalledWith({ kind: "candidates", id: "c1" }));
  }, 30_000);
});
