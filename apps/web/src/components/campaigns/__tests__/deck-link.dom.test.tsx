// @vitest-environment jsdom
/**
 * The pitch deck link variable in the editors: the picker offers "Pitch deck link" and inserts {{deck_link}}; the warning shows (with a link to the Raise
 * profile, where the deck is uploaded) only when the text uses the variable AND the workspace has no deck; the Message Library checks list it the same way;
 * the campaign page's checklist shows an item for it. Nothing here sends anything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ApiError } from "@/lib/api/http";

const api = vi.hoisted(() => ({ getDeck: vi.fn() }));
// the Funding suite answer (suite access): on unless a test turns it off
const fundingSuite = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => ({ enabled: fundingSuite.enabled, loading: false }) }));
vi.mock("@/lib/api/funding-raise-deck-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/funding-raise-deck-api")>()), ...api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));

import { DeckLinkNotice } from "@/components/campaigns/DeckLinkNotice";
import { CampaignSetupChecklist } from "@/components/campaigns/CampaignSetupChecklist";
import { ChecksPanel } from "@/components/library/ChecksPanel";
import { VariablePicker } from "@/components/library/VariablePicker";
import { buildSetupChecklist } from "@/lib/campaign-setup";
import { checkTemplate } from "@/lib/template-variables";

const answer = (hasDeck: boolean) => ({ deck: hasDeck ? { name: "Deck.pdf", kind: "pdf", mime: "application/pdf", size_bytes: 10, uploaded_at: "2026-11-02T08:00:00.000Z", uploaded_by: "u" } : null, links: [], limits: { max_upload_mb: 20, kinds: ["pdf", "pptx"] } });
function mount(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  api.getDeck.mockReset();
  fundingSuite.enabled = true;
});
afterEach(cleanup);

describe("the picker", () => {
  it("offers Pitch deck link in its own group and inserts {{deck_link}}", async () => {
    const onInsert = vi.fn();
    const user = userEvent.setup();
    mount(<VariablePicker onInsert={onInsert} />);
    await user.click(screen.getByRole("button", { name: /More/ }));
    expect(screen.getByText("Pitch deck")).toBeTruthy();
    await user.click(screen.getByText("Pitch deck link"));
    expect(onInsert).toHaveBeenCalledWith("{{deck_link}}");
  });
  it("without the Funding suite the picker has no Pitch deck group (suite access)", async () => {
    fundingSuite.enabled = false;
    const user = userEvent.setup();
    mount(<VariablePicker onInsert={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: /More/ }));
    expect(screen.getByText("About the person")).toBeTruthy();
    expect(screen.queryByText("Pitch deck")).toBeNull();
    expect(screen.queryByText("Pitch deck link")).toBeNull();
  });
});

describe("DeckLinkNotice (under the campaign message editors)", () => {
  it("text without the variable: nothing is shown and the server is never asked (no query client needed)", () => {
    render(<MemoryRouter><DeckLinkNotice texts={["Hi {{first_name}}", null, undefined]} /></MemoryRouter>);
    expect(screen.queryByTestId("deck-link-warning")).toBeNull();
    expect(api.getDeck).not.toHaveBeenCalled();
  });
  it("uses the variable and there is no deck: warns in words and links to the Raise profile", async () => {
    api.getDeck.mockResolvedValue(answer(false));
    mount(<DeckLinkNotice texts={["Our deck: {{deck_link}}"]} />);
    const warning = await screen.findByTestId("deck-link-warning");
    expect(warning.getAttribute("role")).toBe("alert");
    expect(warning.textContent).toMatch(/no pitch deck yet/);
    expect(warning.textContent).toMatch(/held, not sent/);
    expect(warning.textContent).not.toMatch(/[–—]/);
    expect(screen.getByRole("link", { name: /Upload your deck on the Raise profile/ }).getAttribute("href")).toBe("/raise/profile");
  });
  it("the other spelling {deck_link} counts too", async () => {
    api.getDeck.mockResolvedValue(answer(false));
    mount(<DeckLinkNotice texts={["Our deck: {deck_link}"]} />);
    expect(await screen.findByTestId("deck-link-warning")).toBeTruthy();
  });
  it("a deck exists: no warning", async () => {
    api.getDeck.mockResolvedValue(answer(true));
    mount(<DeckLinkNotice texts={["Our deck: {{deck_link}}"]} />);
    await waitFor(() => expect(api.getDeck).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("deck-link-warning")).toBeNull();
  });
  it("the Raise area is not available for this workspace (404): the link cannot be made either, so it warns", async () => {
    api.getDeck.mockRejectedValue(new ApiError("Not found", 404));
    mount(<DeckLinkNotice texts={["{{deck_link}}"]} />);
    expect(await screen.findByTestId("deck-link-warning")).toBeTruthy();
  });
  it("shows nothing while it is still asking", () => {
    api.getDeck.mockReturnValue(new Promise(() => {}));
    mount(<DeckLinkNotice texts={["{{deck_link}}"]} />);
    expect(screen.queryByTestId("deck-link-warning")).toBeNull();
  });
});

describe("Message Library checks", () => {
  it("list the missing deck as a warning with a link to the Raise profile", () => {
    const checks = checkTemplate({ message: "Deck: {{deck_link}}", type: "follow_up", hasDeck: false });
    render(<MemoryRouter><ChecksPanel checks={checks} onFix={() => {}} /></MemoryRouter>);
    expect(screen.getByText(/no pitch deck yet/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Upload your deck" }).getAttribute("href")).toBe("/raise/profile");
  });
});

describe("campaign setup", () => {
  const items = (over: object) => buildSetupChecklist({ senderNames: ["QA"], hasLeadSheet: true, leadSheetName: "S", leadCount: 3, messageTemplate: "Hi", followUpProblem: null, workingHours: { monday: { active: true, from: "09:00", to: "17:00" } }, ...over });
  it("shows the Pitch deck item with a link, and Start is not blocked", async () => {
    const list = items({ usesDeckLink: true, hasDeck: false });
    render(<MemoryRouter><CampaignSetupChecklist items={list} onOpenTab={() => {}} onStart={() => {}} isStarting={false} /></MemoryRouter>);
    expect(screen.getByText("Pitch deck")).toBeTruthy();
    expect(screen.getByText(/held, not sent, until you upload one/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Upload your deck" }).getAttribute("href")).toBe("/raise/profile");
    expect((screen.getByRole("button", { name: /Start campaign/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});
