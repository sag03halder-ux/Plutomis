// @vitest-environment jsdom
/** Find jobs: nothing is searched while typing; Search sends the filters; Track sends the LinkedIn job id; a tracked job shows its stage; errors show the way out. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ApiError } from "@/lib/api/http";
import { app, job } from "./fixtures";

const api = vi.hoisted(() => ({ searchJobs: vi.fn(), createApplication: vi.fn(), alertJobs: vi.fn(), searches: vi.fn(), job: vi.fn(), markJob: vi.fn(), lookup: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/career-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/career-api")>()), careerApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import CareerJobs from "@/pages/CareerJobs";

// jsdom has no ResizeObserver (the switches measure themselves)
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

function mount(url = "/career/jobs") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[url]}><CareerJobs /></MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  api.canWrite = true;
  api.searchJobs.mockReset().mockResolvedValue({ items: [job(), job({ linkedin_job_id: "4002", title: "Design Lead", application_id: "app-9", application_stage: "applied" })], next_cursor: "c2" });
  api.createApplication.mockReset().mockResolvedValue({ created: true, application: app() });
  api.alertJobs.mockReset().mockResolvedValue({ items: [], total: 0 });
  api.searches.mockReset().mockResolvedValue({ items: [] });
  api.job.mockReset();
  api.lookup.mockReset().mockResolvedValue({ items: [] });
});
afterEach(cleanup);

describe("Find jobs", () => {
  it("searches only on Search, with the filters set", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText("Job title or keywords"), "product designer");
    expect(api.searchJobs).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /More filters/ }));
    await user.click(screen.getByRole("button", { name: "Remote" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(api.searchJobs).toHaveBeenCalledWith({ keywords: "product designer", work_modes: ["remote"] }, undefined));
    expect(await screen.findByText("Senior Product Designer")).toBeTruthy();
    expect(screen.getByText(/In your tracker: Applied/)).toBeTruthy();
  });
  it("Track sends the LinkedIn job id and the card then says it is tracked", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText("Job title or keywords"), "designer");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.click(await screen.findByRole("button", { name: "Track Senior Product Designer" }));
    await waitFor(() => expect(api.createApplication).toHaveBeenCalledWith({ linkedin_job_id: "4001" }));
    expect(await screen.findByText(/In your tracker: Saved/)).toBeTruthy();
  });
  it("loads more with the cursor", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText("Job title or keywords"), "designer");
    await user.click(screen.getByRole("button", { name: "Search" }));
    api.searchJobs.mockResolvedValueOnce({ items: [job({ linkedin_job_id: "4003", title: "UX Writer" })], next_cursor: null });
    await user.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(api.searchJobs).toHaveBeenLastCalledWith({ keywords: "designer" }, "c2"));
    expect(await screen.findByText("UX Writer")).toBeTruthy();
  });
  it("no own LinkedIn account: says so and links to the accounts page", async () => {
    api.searchJobs.mockRejectedValue(new ApiError("Connect your own LinkedIn account first (LinkedIn accounts page).", 409, "no_linkedin_account"));
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText("Job title or keywords"), "designer");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Connect your own LinkedIn account")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open LinkedIn accounts" }).getAttribute("href")).toBe("/accounts");
  });
  it("a viewer can search but gets no Track button", async () => {
    api.canWrite = false;
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText("Job title or keywords"), "designer");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("Senior Product Designer");
    expect(screen.queryByRole("button", { name: /^Track / })).toBeNull();
  });
  it("the alerts tab explains when nothing is new", async () => {
    mount("/career/jobs?tab=alerts");
    expect(await screen.findByText("No new jobs from alerts")).toBeTruthy();
  });
});
