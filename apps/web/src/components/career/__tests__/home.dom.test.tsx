// @vitest-environment jsdom
/** Career home: the first visit explains the three steps and says Career never applies; a filled home shows the counts, due reminders and Done clears one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HomeSummary } from "@/lib/api/career-api";
import { app } from "./fixtures";

const api = vi.hoisted(() => ({ home: vi.fn(), patchApplication: vi.fn(), createApplication: vi.fn(), markJob: vi.fn() }));
vi.mock("@/lib/api/career-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/career-api")>()), careerApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: true }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import CareerHome from "@/pages/CareerHome";

const zero = { saved: 0, applied: 0, screening: 0, interview: 0, offer: 0, rejected: 0, withdrawn: 0 };
const base: HomeSummary = {
  counts: zero, total: 0, applied_this_week: 0, response_rate: null, due: [], upcoming: [], interviews: [],
  profile: { done: 1, total: 3, steps: [{ key: "targets", done: true, label: "Say which roles you want" }, { key: "resume", done: false, label: "Add your resume text" }, { key: "linkedin", done: false, label: "Read your LinkedIn profile" }] },
  targets: ["Product designer"], searches: { total: 0, alerts_on: 0 }, new_jobs: { items: [], total: 0 },
};
function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><TooltipProvider><MemoryRouter><CareerHome /></MemoryRouter></TooltipProvider></QueryClientProvider>);
}
beforeEach(() => { api.home.mockReset(); api.patchApplication.mockReset().mockResolvedValue(app()); });
afterEach(cleanup);

describe("Career home", () => {
  it("first visit: three steps and the honest line about applying", async () => {
    api.home.mockResolvedValue(base);
    mount();
    expect(await screen.findByText("Start your job search in three steps")).toBeTruthy();
    expect(screen.getAllByText(/Career never applies for you/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Set up my profile" }).getAttribute("href")).toBe("/career/profile");
  });
  it("filled: counts, a due reminder, and Done clears it", async () => {
    const due = app({ id: "app-7", title: "Design Lead", stage: "applied", reminder_at: "2026-11-01T09:00:00.000Z", reminder_due: true });
    api.home.mockResolvedValue({ ...base, counts: { ...zero, saved: 3, applied: 2, interview: 1 }, total: 6, response_rate: 33, due: [due] });
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText("33%")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Mark the reminder for Design Lead done" }));
    await waitFor(() => expect(api.patchApplication).toHaveBeenCalledWith("app-7", { reminder_at: null }));
  });
  it("a switched-off suite is a calm message", async () => {
    const { ApiError } = await import("@/lib/api/http");
    api.home.mockRejectedValue(new ApiError("Not found", 404, "not_found"));
    mount();
    expect(await screen.findByText("Career is not switched on for this workspace")).toBeTruthy();
  });
});
