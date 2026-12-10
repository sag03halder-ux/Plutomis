// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { installIntersectionStub } from "@/components/ds/__tests__/io-stub";

const api = vi.hoisted(() => ({ getPipeline: vi.fn(), getPipelinePeople: vi.fn(), markInvestorStage: vi.fn(), undoInvestorMark: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/fundraising-api", () => ({
  getPipeline: api.getPipeline, getPipelinePeople: api.getPipelinePeople, markInvestorStage: api.markInvestorStage, undoInvestorMark: api.undoInvestorMark,
}));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import { FundraisingTab } from "../FundraisingTab";

const stage = (key: string, label: string, over: Record<string, unknown> = {}) => ({ key, label, hint: "", reached: 0, implied: 0, moved_on: 0, ended_here: 0, waiting: 0, step_rate: null, ...over });
const funnel = (over: Record<string, unknown> = {}) => ({
  investors: 10, funds: 3, passed: 1, ended: 2,
  stages: [
    stage("added", "In your list", { reached: 10, moved_on: 6, waiting: 4 }),
    stage("contacted", "Contacted", { reached: 6, moved_on: 3, waiting: 2, ended_here: 1, step_rate: 60 }),
    stage("replied", "Replied", { reached: 3, implied: 1, moved_on: 1, waiting: 2, step_rate: 50 }),
    stage("intro_call", "Intro call", { reached: 1, moved_on: 0, waiting: 1, step_rate: 33.3 }),
    stage("partner_meeting", "Partner meeting", { reached: 0, moved_on: 0, waiting: 0, step_rate: 0 }),
    stage("term_sheet", "Term sheet", { reached: 0, moved_on: null, waiting: null, step_rate: null }),
  ],
  ...over,
});
const person = { lead_id: "l1", person_id: null, name: "Ann Alpha", headline: "Partner at Alpha", company: "Alpha", fund: { id: "f", name: "Alpha Ventures", slug: "alpha-ventures" }, stage: "replied", implied: false, passed: false, ended: false };

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><FundraisingTab /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  api.canWrite = true;
  api.getPipeline.mockReset().mockResolvedValue(funnel());
  api.getPipelinePeople.mockReset().mockResolvedValue({ total: 1, items: [person] });
  api.markInvestorStage.mockReset().mockResolvedValue({});
  api.undoInvestorMark.mockReset().mockResolvedValue({});
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Fundraising tab", () => {
  it("shows a loading state, then the six stages with counts and step rates", async () => {
    mount();
    expect(screen.getByLabelText("Loading the fundraising pipeline")).toBeTruthy();
    await screen.findByLabelText("Fundraising stages");
    expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(6);
    expect(screen.getByText("60%")).toBeTruthy();
    expect(screen.getByText("1 implied")).toBeTruthy();
    expect(screen.getByText(/Nothing is tracked after a term sheet/)).toBeTruthy();
  });

  it("explains how to start when there are no investors", async () => {
    api.getPipeline.mockResolvedValue(funnel({ investors: 0, funds: 0, passed: 0, stages: [] }));
    mount();
    expect(await screen.findByText("No investors in your pipeline yet")).toBeTruthy();
    expect(screen.getByText("Open VC funds")).toBeTruthy();
  });

  it("shows an error with a retry, never an empty pipeline", async () => {
    api.getPipeline.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(funnel());
    mount();
    expect(await screen.findByText("Could not load the fundraising pipeline")).toBeTruthy();
    expect(screen.getByText("boom")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByLabelText("Fundraising stages");
  });

  it("opens the people behind a number and offers the stage menu to people who can edit", async () => {
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Replied: 3 investors. Open these people" }));
    await waitFor(() => expect(api.getPipelinePeople).toHaveBeenCalledWith({ stage: "replied", state: "reached", limit: 50, offset: 0 }, expect.anything()));
    expect(await screen.findByText("Ann Alpha")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update the stage of Ann Alpha" })).toBeTruthy();
  });

  it("shows the first 50 people behind a number, then the next 50 as the list scrolls, with the server's total and an end line", async () => {
    const io = installIntersectionStub();
    const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ ...person, lead_id: `l${from + i}`, name: `Investor ${String(from + i).padStart(3, "0")}` }));
    api.getPipelinePeople
      .mockResolvedValueOnce({ total: 70, items: many(0, 50), next_offset: 50 })
      .mockResolvedValueOnce({ total: 70, items: many(50, 20), next_offset: null });
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Replied: 3 investors. Open these people" }));
    await screen.findByText("Investor 000");
    const box = screen.getByTestId("pipeline-people");
    expect(box.querySelectorAll("li")).toHaveLength(50);
    expect(box.textContent).toContain("(70)"); // the heading count is the server's
    expect(screen.getByText("Showing 50 of 70")).toBeTruthy();
    act(() => io.intersect());
    await screen.findByText("Investor 069");
    expect(box.querySelectorAll("li")).toHaveLength(70);
    expect(api.getPipelinePeople).toHaveBeenLastCalledWith({ stage: "replied", state: "reached", limit: 50, offset: 50 }, expect.anything());
    expect(screen.getByTestId("list-end")).toBeTruthy();
  });

  it("a viewer sees the people but no stage menu", async () => {
    api.canWrite = false;
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Replied: 3 investors. Open these people" }));
    await screen.findByText("Ann Alpha");
    expect(screen.queryByRole("button", { name: /Update the stage of/ })).toBeNull();
  });
});
