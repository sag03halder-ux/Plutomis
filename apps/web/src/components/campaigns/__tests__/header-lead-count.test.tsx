// @vitest-environment jsdom
/** The campaign header and its delete dialog count the people from the overview (counted from the leads), not from the counter on the row. */
import { describe, expect, it, vi } from "vitest";
import { afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/components/copilot/AiCreatedBadge", () => ({ AiCreatedBadge: () => null }));

import { CampaignHeader } from "@/components/campaigns/CampaignHeader";

const overview = (total: number) => ({ id: "c1", lead_counts: { total, by_status: {} }, sent_today: { invites: 2, messages: 0, inmails: 0 }, invite_capacity_today: 10, last_send_at: null, reasons: [], senders: [] });
const campaign = { id: "c1", name: "ICP outreach", status: "paused", source_type: "linkedin_search", total_leads: 14 };

const view = (ov?: any, c: any = campaign) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <CampaignHeader campaign={c} selectedAccounts={[{ id: "a1", account_name: "Sample Owner" }]} allAccounts={[{ id: "a1", account_name: "Sample Owner" }]} overview={ov} onDeleteCampaign={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

afterEach(cleanup);

describe("CampaignHeader lead count", () => {
  it("shows the count from the leads, not the stale counter (was: 14 leads when the list said 56)", () => {
    view(overview(56));
    expect(screen.getByText(/56 leads/)).toBeTruthy();
    expect(screen.queryByText(/14 leads/)).toBeNull();
  });
  it("falls back to the counter while the overview loads, and says nothing for zero", () => {
    const { unmount } = view(undefined);
    expect(screen.getByText(/14 leads/)).toBeTruthy();
    unmount();
    view(undefined, { ...campaign, total_leads: 0 });
    expect(screen.queryByText(/leads/)).toBeNull();
  });
  it("uses the singular for one person", () => {
    view(overview(1));
    expect(screen.getByText(/ 1 lead$/)).toBeTruthy();
  });
  it("the delete dialog quotes the same number", async () => {
    view(overview(56));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /more|actions|campaign options/i }));
    await user.click(await screen.findByText("Delete campaign"));
    expect(await screen.findByText(/and all 56 associated leads/)).toBeTruthy();
  });
});
