// @vitest-environment jsdom
/** The raise profile page: prefill, the read only Business Profile card, validation that blocks a save, the exact body sent, discard, viewers, thin data. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const api = vi.hoisted(() => ({ getRaiseProfile: vi.fn(), saveRaiseProfile: vi.fn(), getRaiseSummary: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/funding-raise-api", () => ({ getRaiseProfile: api.getRaiseProfile, saveRaiseProfile: api.saveRaiseProfile, getRaiseSummary: api.getRaiseSummary }));
vi.mock("@/lib/api/funding-raise-deck-api", () => ({ getDeck: vi.fn().mockResolvedValue({ deck: null, links: [], limits: { max_upload_mb: 50, kinds: ["pdf", "pptx"] } }) }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import RaiseProfilePage from "@/pages/RaiseProfile";
import { emptyProfileAnswer, mockBusiness, mockProfile, mockProfileInput, mockSummary } from "@/lib/funding-raise-mock";

let qc: QueryClient;
function mount() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><RaiseProfilePage /></MemoryRouter></QueryClientProvider>);
}
const answer = (profile = mockProfile(), business = mockBusiness) => ({ profile, business, missing: [] });

beforeEach(() => {
  api.canWrite = true;
  api.getRaiseProfile.mockReset().mockResolvedValue(answer());
  api.saveRaiseProfile.mockReset().mockImplementation(async (p) => answer({ ...mockProfile(), ...p }));
  // the step bar reads the cockpit summary; it must never overwrite what the form shows (the summary carries the same profile)
  api.getRaiseSummary.mockReset().mockImplementation(async () => mockSummary({ profile: answer() }));
});
afterEach(cleanup);

describe("Raise profile page", () => {
  it("shows the pitch deck card above the form", async () => {
    mount();
    expect(await screen.findByTestId("deck-empty")).toBeTruthy();
    expect(await screen.findByLabelText("Round size (USD)")).toBeTruthy();
  });

  it("prefills the form from the saved profile and shows the Business Profile read only with a link to edit it there", async () => {
    mount();
    expect((await screen.findByLabelText("Round size (USD)") as HTMLInputElement).value).toBe("2000000");
    expect((screen.getByLabelText("Monthly revenue (USD)") as HTMLInputElement).value).toBe("15000");
    expect(screen.getByRole("button", { name: "B2B SaaS" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Fintech" }).getAttribute("aria-pressed")).toBe("false");
    const prefill = screen.getByTestId("business-prefill");
    expect(prefill.textContent).toContain("Acme Reach");
    expect(prefill.querySelector("input, textarea")).toBeNull();
    expect(screen.getByRole("link", { name: /Edit in Business Profile/ }).getAttribute("href")).toBe("/settings?tab=business-profile");
  });

  it("shows nothing to save until something changes, then a save bar", async () => {
    const user = userEvent.setup();
    mount();
    const target = await screen.findByLabelText("Round size (USD)");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
    await user.clear(target);
    await user.type(target, "3000000");
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeTruthy();
  });

  it("saves the exact contract body: numbers as numbers, blanks as null, lists as lists", { timeout: 15_000 }, async () => {
    const user = userEvent.setup();
    mount();
    const target = await screen.findByLabelText("Round size (USD)");
    await user.clear(target);
    await user.type(target, "3,000,000");
    await user.clear(screen.getByLabelText("Smallest cheque you would take (USD)"));
    await user.click(screen.getByRole("button", { name: "Fintech" }));
    await user.clear(screen.getByLabelText("Where you operate or will"));
    await user.type(screen.getByLabelText("Where you operate or will"), "India, Singapore, ");
    await user.click(screen.getByRole("button", { name: "Save raise profile" }));
    await waitFor(() => expect(api.saveRaiseProfile).toHaveBeenCalledTimes(1));
    const sent = api.saveRaiseProfile.mock.calls[0][0];
    expect(sent).toMatchObject({ round_name: "Seed", target_usd: 3_000_000, min_cheque_usd: null, needs_lead: true, business_model: "b2b_saas", sectors: ["b2b_saas", "ai", "fintech"], status: "live", runway_months: 9 });
    expect(sent.geography).toEqual({ company_country: "India", operate_in: ["India", "Singapore"], open_to: ["India", "Singapore"] });
    expect(sent.traction).toEqual({ revenue: 15000, users: 120, growth: 18, summary: "Revenue doubled in two quarters with no paid marketing." });
    expect(Object.keys(sent).sort()).toEqual(Object.keys(mockProfileInput()).sort());
    for (const k of ["saved", "round_stage", "revision", "updated_at", "business"]) expect(sent).not.toHaveProperty(k);
  });

  it("a refetch of the step bar's summary never resets what the person is typing", async () => {
    const user = userEvent.setup();
    mount();
    const target = await screen.findByLabelText("Round size (USD)");
    await waitFor(() => expect(api.getRaiseSummary).toHaveBeenCalled());
    await user.clear(target);
    await user.type(target, "3500000");
    await qc.refetchQueries({ queryKey: ["funding-raise", "ws-1", "summary"] });
    expect(api.getRaiseSummary).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText("Round size (USD)") as HTMLInputElement).value).toBe("3500000");
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeTruthy();
  });

  it("blocks the save and says what is wrong when a value is invalid", async () => {
    const user = userEvent.setup();
    mount();
    const min = await screen.findByLabelText("Smallest cheque you would take (USD)");
    await user.clear(min);
    await user.type(min, "9000000");
    await user.clear(screen.getByLabelText("Deck link"));
    await user.type(screen.getByLabelText("Deck link"), "x");
    await user.click(screen.getByRole("button", { name: "Save raise profile" }));
    expect(await screen.findByText("The smallest cheque cannot be above the round size.")).toBeTruthy();
    expect(screen.getByText("Use a full link that starts with https://")).toBeTruthy();
    expect(screen.getByText("Fix the fields marked above, then save again.")).toBeTruthy();
    expect(api.saveRaiseProfile).not.toHaveBeenCalled();
  });

  it("rejects text typed in a number field instead of saving it as 0", async () => {
    const user = userEvent.setup();
    mount();
    const rev = await screen.findByLabelText("Monthly revenue (USD)");
    await user.clear(rev);
    await user.type(rev, "lots");
    await user.click(screen.getByRole("button", { name: "Save raise profile" }));
    expect(await screen.findByText("Enter a number of 0 or more.")).toBeTruthy();
    expect(api.saveRaiseProfile).not.toHaveBeenCalled();
  });

  it("discard puts the saved values back", async () => {
    const user = userEvent.setup();
    mount();
    const target = (await screen.findByLabelText("Round size (USD)")) as HTMLInputElement;
    await user.clear(target);
    await user.type(target, "1");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(target.value).toBe("2000000");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
  });

  it("a thin profile with an empty Business Profile still opens, says what is missing and saves nothing by itself", async () => {
    api.getRaiseProfile.mockResolvedValue(emptyProfileAnswer());
    api.getRaiseSummary.mockResolvedValue(mockSummary({ profile: emptyProfileAnswer() }));
    mount();
    expect(await screen.findByTestId("business-thin")).toBeTruthy();
    expect((screen.getByLabelText("Round size (USD)") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
    expect(screen.getByText(/Empty fields never lower a score/)).toBeTruthy();
  });

  it("is read only for a viewer", async () => {
    api.canWrite = false;
    mount();
    const target = (await screen.findByLabelText("Round size (USD)")) as HTMLInputElement;
    expect(target.readOnly).toBe(true);
    expect((screen.getByRole("button", { name: "Fintech" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/You can view the raise profile/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save raise profile" })).toBeNull();
  });

  it("shows an error with Retry when the profile cannot load", async () => {
    api.getRaiseProfile.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down")).mockResolvedValue(answer());
    api.getRaiseSummary.mockRejectedValue(new Error("down")); // the step bar's summary is down too (else it would fill the profile in)
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText("Could not load your raise profile")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("Round size (USD)")).toBeTruthy();
  });
});
