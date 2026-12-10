// @vitest-environment jsdom
/**
 * A deal whose owner left the workspace, or whose person or company was deleted, used to fail every save ("Member not found",
 * "Person not found"): the sheet re-sent the stored ids and showed Unassigned for the owner. Now the sheet says what is missing,
 * does not send the dead id, and lets the person clear it. The API is a recorder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ updateDeal: vi.fn(), createDeal: vi.fn(), moveDeal: vi.fn(), deleteDeal: vi.fn() }));
const members = vi.hoisted(() => ({ value: { data: [{ user_id: "u-live", name: "Live", role: "member" }], isSuccess: true } as any }));
vi.mock("@/lib/api/crm-api", async (orig) => ({ ...(await orig<any>()), crmApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useTags: () => ({ data: [] }), useWorkspaceRole: () => ({ canWrite: true }) }));
vi.mock("@/hooks/useWorkspaceMembers", () => ({ useWorkspaceMembers: () => members.value }));
vi.mock("@/components/members/MemberPicker", () => ({ MemberPicker: ({ value, placeholder }: any) => <div data-testid="owner-picker">{value.length ? value.join(",") : placeholder}</div> }));
vi.mock("@/components/crm/RecordPicker", () => ({ RecordPicker: ({ kind, value, label }: any) => <div data-testid={`${kind}-picker`}>{value ? label : "none"}</div> }));
vi.mock("@/components/crm/TagPicker", () => ({ TagPicker: ({ children }: any) => <>{children}</> }));
vi.mock("@/components/crm/PropertiesPanel", () => ({ PropertiesPanel: () => null }));
vi.mock("@/components/meeting-notes/MeetingsAndNotes", () => ({ MeetingsAndNotes: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { DealSheet } from "@/components/crm/DealSheet";

const pipeline: any = { id: "pl", name: "Sales", stages: [{ id: "st", name: "Lead", kind: "open" }] };
const deal = (over: Record<string, unknown> = {}): any => ({
  id: "d1", pipeline_id: "pl", stage_id: "st", title: "Acme annual", person_id: "p1", person_name: "Pat", company_id: "c1", company_name: "Acme",
  value: 100, currency: "USD", expected_close: null, owner_user_id: "u-live", status: "open", lost_reason: null, tags: [], properties: {}, ...over,
});

const mount = (d: any) => render(
  <QueryClientProvider client={new QueryClient()}>
    <DealSheet deal={d} pipeline={pipeline} open onOpenChange={() => {}} />
  </QueryClientProvider>,
);

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.updateDeal.mockResolvedValue(deal());
  members.value = { data: [{ user_id: "u-live", name: "Live", role: "member" }], isSuccess: true };
});
afterEach(cleanup);

describe("deal sheet with references that no longer exist", () => {
  it("shows no warning and sends every id when all of them still exist", async () => {
    mount(deal());
    expect(screen.queryByTestId("deal-refs-gone")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateDeal).toHaveBeenCalled());
    expect(api.updateDeal.mock.calls[0]![1]).toMatchObject({ person_id: "p1", company_id: "c1", owner_user_id: "u-live" });
  });

  it("names the owner who left, does not send the dead id, and lets the person clear it", async () => {
    mount(deal({ owner_user_id: "u-gone" }));
    const banner = screen.getByTestId("deal-refs-gone");
    expect(banner.textContent).toMatch(/The owner of this deal is no longer available/);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateDeal).toHaveBeenCalledTimes(1));
    expect("owner_user_id" in api.updateDeal.mock.calls[0]![1]).toBe(false);
    expect(api.updateDeal.mock.calls[0]![1]).toMatchObject({ person_id: "p1", company_id: "c1" });

    await userEvent.click(screen.getByRole("button", { name: "Clear owner" }));
    expect(screen.queryByTestId("deal-refs-gone")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateDeal).toHaveBeenCalledTimes(2));
    expect(api.updateDeal.mock.calls[1]![1].owner_user_id).toBeNull(); // chosen by the person: cleared
  });

  it("names a deleted person and company together", () => {
    mount(deal({ person_name: null, company_name: null }));
    expect(screen.getByTestId("deal-refs-gone").textContent).toMatch(/The person and company of this deal are no longer available/);
    expect(screen.getByTestId("person-picker").textContent).toBe("Person no longer available");
  });

  it("does not call the owner gone while the member list has not loaded", () => {
    members.value = { data: [], isSuccess: false };
    mount(deal({ owner_user_id: "u-gone" }));
    expect(screen.queryByTestId("deal-refs-gone")).toBeNull();
  });
});
