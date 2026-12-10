// @vitest-environment jsdom
/** A failed read of the day's leads is an error with Try again, never "No leads are waiting for review". */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const api = vi.hoisted(() => ({ listPage: vi.fn(), bulkAction: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: api }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import DailyBatchReview from "@/components/leads/DailyBatchReview";

const mount = () => render(<DailyBatchReview leadSheetId="s1" workspaceId="ws-1" refreshKey={0} onChanged={() => {}} />);
beforeEach(() => Object.values(api).forEach((f) => f.mockReset()));
afterEach(cleanup);

describe("DailyBatchReview", () => {
  it("says the leads could not be loaded and retries", async () => {
    api.listPage.mockResolvedValueOnce({ data: null, error: { message: "Server error. Please try again later" } });
    mount();
    expect(await screen.findByText("Could not load the leads waiting for review")).toBeTruthy();
    expect(screen.getByText("Server error. Please try again later")).toBeTruthy();
    expect(screen.queryByText(/No leads are waiting/)).toBeNull();
    api.listPage.mockResolvedValueOnce({ data: { leads: [{ id: "l1", name: "Ada", daily_batch_date: "2026-11-10" }], total: 1, statusCounts: {} }, error: null });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Ada")).toBeTruthy();
  });

  it("still says nothing is waiting when the answer is really empty", async () => {
    api.listPage.mockResolvedValue({ data: { leads: [], total: 0, statusCounts: {} }, error: null });
    mount();
    expect(await screen.findByText(/No leads are waiting for review/)).toBeTruthy();
  });
});
