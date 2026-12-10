// @vitest-environment jsdom
/** The tracker: the board shows each card in its stage column, the Move menu patches the stage, an empty tracker explains, a viewer gets no Move menu. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { app } from "./fixtures";

const api = vi.hoisted(() => ({ applications: vi.fn(), patchApplication: vi.fn(), createApplication: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/career-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/career-api")>()), careerApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import CareerTracker from "@/pages/CareerTracker";

const counts = { saved: 1, applied: 1, screening: 0, interview: 0, offer: 0, rejected: 0, withdrawn: 0 };
function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={["/career/tracker"]}><CareerTracker /></MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  api.canWrite = true;
  api.applications.mockReset().mockResolvedValue({ items: [app(), app({ id: "app-2", title: "Design Lead", company_name: "Acme", stage: "applied", fit_score: 81, reminder_at: "2026-11-01T09:00:00.000Z", reminder_due: true })], counts, total: 2 });
  api.patchApplication.mockReset().mockResolvedValue(app({ stage: "interview" }));
});
afterEach(cleanup);

describe("Tracker", () => {
  it("puts each card in its stage column", async () => {
    mount();
    await screen.findAllByText("Design Lead");
    expect(within(screen.getByTestId("col-saved")).getByText("Senior Product Designer")).toBeTruthy();
    expect(within(screen.getByTestId("col-applied")).getByText("Design Lead")).toBeTruthy();
    expect(within(screen.getByTestId("col-applied")).getByText("Fit 81")).toBeTruthy();
  });
  it("moves a card with the Move menu", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findAllByText("Design Lead");
    const col = screen.getByTestId("col-saved");
    await user.click(within(col).getByRole("button", { name: "Move Senior Product Designer at Northwind to another stage" }));
    await user.click(await screen.findByRole("menuitem", { name: "Interview" }));
    await waitFor(() => expect(api.patchApplication).toHaveBeenCalledWith("app-1", { stage: "interview" }));
  });
  it("explains an empty tracker", async () => {
    api.applications.mockResolvedValue({ items: [], counts: { ...counts, saved: 0, applied: 0 }, total: 0 });
    mount();
    expect(await screen.findByText("Nothing tracked yet")).toBeTruthy();
  });
  it("a viewer sees the board without Move menus or Add a job", async () => {
    api.canWrite = false;
    mount();
    await screen.findAllByText("Design Lead");
    expect(screen.queryByRole("button", { name: /to another stage/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a job" })).toBeNull();
    expect(screen.getByText(/can view Career but not change it/)).toBeTruthy();
  });
});
