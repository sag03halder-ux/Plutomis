// @vitest-environment jsdom
/**
 * The "Intro path" card of an investor's record and its draft dialog: hidden for anyone who is not an investor, the best route first, the honest
 * empty states, the shared-connection count with its age, the draft dialog (two editable texts, copy, loading, errors, 402) and the template action.
 * The API is a recorder; nothing here reaches a server or a model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { installIntersectionStub } from "@/components/ds/__tests__/io-stub";

const api = vi.hoisted(() => ({ personPath: vi.fn(), draft: vi.fn() }));
const add = vi.hoisted(() => vi.fn());
// the Funding suite answer (suite access): on unless a test turns it off
const fundingSuite = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => ({ enabled: fundingSuite.enabled, loading: false }) }));
vi.mock("@/lib/api/fundraising-intro-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/fundraising-intro-api")>()), fundraisingIntroApi: api }));
vi.mock("@/lib/warm-intro-templates", () => ({ addWarmIntroTemplates: add }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { IntroPathCard } from "@/components/crm/IntroPathCard";
import { ApiError } from "@/lib/api/http";
import type { IntroPath } from "@/lib/api/fundraising-intro-api";

const founder = { kind: "portfolio_founder" as const, lead_id: "L-dev", person_id: "p-dev", name: "Dev Patel", company: "NewCo", year: 2025, profile_url: "https://linkedin.com/in/dev-patel", why: "Dev Patel founded NewCo, which Orbit Capital backed in 2025, and you are connected on LinkedIn." };
const colleague = { kind: "colleague" as const, lead_id: "L-bee", person_id: null, name: "Partner Bee", title: "Partner", why: "Partner Bee, Partner, is at Orbit Capital and you are connected on LinkedIn." };
const mutual = { kind: "mutual" as const, profile_url: "https://www.linkedin.com/in/asha-rao", why: "You share 4 connections with Asha Rao. LinkedIn shows who they are on their profile; it does not share the names with Plutomis." };

const path = (over: Partial<IntroPath> = {}): IntroPath => ({
  investor: true,
  lead: { id: "L0", person_id: "p0", name: "Asha Rao", profile_url: "https://www.linkedin.com/in/asha-rao", connected: false, connected_since: null },
  fund: { id: "F1", name: "Orbit Capital", slug: "orbit" },
  investor_person: { id: "FP1", name: "Asha Rao", title: "General Partner" },
  routes: [colleague, founder, mutual],
  best: colleague,
  shared_connections: { count: 4, as_of: "2026-08-01T00:00:00.000Z", stale: true },
  portfolio: { available: true, founders_total: 3, founders_connected: 1, top_sector: "fintech" },
  portfolio_founders: [
    { name: "Dev Patel", company: "NewCo", year: 2025, linkedin_url: null, connected: true },
    { name: "Nobody Known", company: "NoCo", year: 2024, linkedin_url: "https://www.linkedin.com/in/nobody-known", connected: false },
  ],
  connections: { count: 120, latest_added_at: "2026-10-30T00:00:00.000Z" },
  needs_connections: false,
  ...over,
});

const renderCard = (canWrite = true) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <IntroPathCard personId="p0" canWrite={canWrite} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  api.personPath.mockReset();
  api.draft.mockReset();
  add.mockReset();
  fundingSuite.enabled = true;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("IntroPathCard", () => {
  it("without the Funding suite: renders nothing and never asks the server (suite access)", async () => {
    fundingSuite.enabled = false;
    api.personPath.mockResolvedValue(path());
    const { container } = renderCard();
    await new Promise((r) => setTimeout(r, 30));
    expect(api.personPath).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="intro-path-card"]')).toBeNull();
  });

  it("renders nothing for a person who is not an investor, and for a 404", async () => {
    api.personPath.mockResolvedValue({ investor: false });
    const { container } = renderCard();
    await waitFor(() => expect(api.personPath).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('[data-testid="intro-path-card"]')).toBeNull();
    cleanup();
    api.personPath.mockRejectedValue(new ApiError("not found", 404, "not_found"));
    const second = renderCard();
    await new Promise((r) => setTimeout(r, 20));
    expect(second.container.querySelector('[data-testid="intro-path-card"]')).toBeNull();
  });

  it("shows the best route first, then the others, the shared count with its age, and who is not connected yet", async () => {
    api.personPath.mockResolvedValue(path());
    renderCard();
    const best = await screen.findByTestId("intro-best-route");
    expect(best.textContent).toContain("Best route");
    expect(best.textContent).toContain("Partner Bee");
    const rows = screen.getAllByTestId("intro-route");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("Dev Patel"), expect.stringContaining("Shared connections")]);
    expect(rows[0].textContent).toContain("NewCo");
    expect(screen.getByText(/LinkedIn counted 4 shared connections/)).toBeTruthy();
    expect(screen.getByText(/That may be out of date/)).toBeTruthy();
    expect(screen.getByText(/1 portfolio founder you are not connected to yet/)).toBeTruthy();
    expect(screen.getByText(/Based on 120 LinkedIn connections/)).toBeTruthy();
    // the shared connection row links to the LinkedIn profile, in a new tab, with no names promised
    const link = screen.getByRole("link", { name: /See who on LinkedIn/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(document.body.textContent).not.toMatch(/[–—]/);
  });

  it("says to import connections when the workspace has none", async () => {
    api.personPath.mockResolvedValue(path({ routes: [], best: null, shared_connections: null, needs_connections: true, connections: { count: 0, latest_added_at: null } }));
    renderCard();
    expect(await screen.findByTestId("intro-empty-connections")).toBeTruthy();
    expect(screen.getByText("Import your LinkedIn connections to find paths")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Import connections" }).getAttribute("href")).toBe("/lists");
    expect((screen.getByRole("button", { name: /Draft intro with Xupy/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says no route was found when connections exist but nothing matches", async () => {
    api.personPath.mockResolvedValue(path({ routes: [], best: null, shared_connections: null }));
    renderCard();
    expect(await screen.findByTestId("intro-empty-routes")).toBeTruthy();
  });

  it("shows an error with a retry for a real failure", async () => {
    api.personPath.mockRejectedValueOnce(new ApiError("boom", 500)).mockRejectedValueOnce(new ApiError("boom", 500)).mockResolvedValue(path());
    renderCard();
    expect(await screen.findByText("Could not load the intro path.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("intro-best-route")).toBeTruthy();
  });

  it("hides the actions from a viewer", async () => {
    api.personPath.mockResolvedValue(path());
    renderCard(false);
    await screen.findByTestId("intro-best-route");
    expect(screen.queryByRole("button", { name: /Draft intro/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add warm-intro template/ })).toBeNull();
  });

  it("adds the templates only when the button is pressed", async () => {
    api.personPath.mockResolvedValue(path());
    add.mockResolvedValue({ added: ["Warm intro request", "Forwardable blurb"], existing: [] });
    renderCard();
    await screen.findByTestId("intro-best-route");
    expect(add).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Add warm-intro template to Message library/ }));
    await waitFor(() => expect(add).toHaveBeenCalledWith("ws-1"));
  });
});

describe("the draft dialog", () => {
  const open = async () => {
    api.personPath.mockResolvedValue(path());
    renderCard();
    await screen.findByTestId("intro-best-route");
    await userEvent.click(screen.getByRole("button", { name: /Draft intro with Xupy/ }));
    return screen.findByRole("dialog");
  };

  it("does not call the model until Write drafts is pressed, then shows two editable texts with copy buttons", async () => {
    api.draft.mockResolvedValue({ message_to_connector: "Hi Partner, would you introduce me?", forwardable_blurb: "I build invoicing tools.", connector: { lead_id: "L-bee", name: "Partner Bee", why: "x" }, missing_profile: false });
    await open();
    expect(api.draft).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Write drafts/ }));
    const message = (await screen.findByLabelText(/Message to Partner Bee/)) as HTMLTextAreaElement;
    expect(api.draft).toHaveBeenCalledWith("L0", "L-bee");
    expect(message.value).toBe("Hi Partner, would you introduce me?");
    await userEvent.type(message, " Thanks.");
    expect(message.value.endsWith(" Thanks.")).toBe(true);
    expect((screen.getByLabelText("Note they can forward") as HTMLTextAreaElement).value).toBe("I build invoicing tools.");
    expect(screen.getAllByRole("button", { name: /Copy/ })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Write again/ })).toBeTruthy();
    expect(screen.getByText(/Nothing is sent/)).toBeTruthy();
  });

  it("suggests filling the business profile when the drafts are generic", async () => {
    api.draft.mockResolvedValue({ message_to_connector: "a", forwardable_blurb: "b", connector: { lead_id: "L-bee", name: "Partner Bee", why: "x" }, missing_profile: true });
    await open();
    await userEvent.click(screen.getByRole("button", { name: /Write drafts/ }));
    expect(await screen.findByRole("link", { name: /Add it in your business profile/ })).toBeTruthy();
  });

  it("lets the person choose who to ask", async () => {
    api.draft.mockResolvedValue({ message_to_connector: "a", forwardable_blurb: "b", connector: { lead_id: "L-dev", name: "Dev Patel", why: "x" }, missing_profile: false });
    await open();
    await userEvent.selectOptions(screen.getByLabelText("Who to ask"), "L-dev");
    await userEvent.click(screen.getByRole("button", { name: /Write drafts/ }));
    await waitFor(() => expect(api.draft).toHaveBeenCalledWith("L0", "L-dev"));
  });

  it("handles AI credits used up (402) with a link to usage, not a raw error", async () => {
    api.draft.mockRejectedValue(new ApiError("Your workspace has used all of its AI credits.", 402, "ai_credits_exhausted"));
    await open();
    await userEvent.click(screen.getByRole("button", { name: /Write drafts/ }));
    expect(await screen.findByText(/Your AI credits are used up/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /See usage and credits/ }).getAttribute("href")).toBe("/settings?tab=usage");
  });

  it("handles the hourly limit and a general failure", async () => {
    api.draft.mockRejectedValueOnce(new ApiError("slow down", 429, "rate_limited")).mockRejectedValueOnce(new ApiError("raw provider text", 503, "unavailable"));
    await open();
    await userEvent.click(screen.getByRole("button", { name: /Write drafts/ }));
    expect(await screen.findByText("Too many drafts this hour. Try again later.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Write drafts/ }));
    expect(await screen.findByText("Could not write the drafts. Please try again.")).toBeTruthy();
    expect(screen.queryByText(/raw provider text/)).toBeNull();
  });

  it("shows a loading line and disables the button while writing", async () => {
    let finish: (v: unknown) => void = () => {};
    api.draft.mockReturnValue(new Promise((r) => (finish = r)));
    await open();
    await userEvent.click(screen.getByRole("button", { name: /Write drafts/ }));
    expect(await screen.findByText(/Xupy is writing the drafts/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Write drafts/ }) as HTMLButtonElement).disabled).toBe(true);
    finish({ message_to_connector: "a", forwardable_blurb: "b", connector: { lead_id: "L-bee", name: "Partner Bee", why: "x" }, missing_profile: false });
    expect(await screen.findByLabelText("Note they can forward")).toBeTruthy();
  });
});

describe("IntroPathCard long lists", () => {
  const manyRoutes = (n: number) => Array.from({ length: n }, (_, i) => ({ ...founder, lead_id: `L-${i}`, name: `Founder ${String(i).padStart(3, "0")}` }));
  const manyFounders = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Unknown ${String(i).padStart(3, "0")}`, company: `Co ${i}`, year: 2024, linkedin_url: null, connected: false }));

  it("shows 50 other routes first and reveals 50 more as the list scrolls, never all at once", async () => {
    const io = installIntersectionStub();
    const routes = [colleague, ...manyRoutes(120)];
    api.personPath.mockResolvedValue(path({ routes, best: colleague }));
    renderCard();
    await screen.findByText("Other routes");
    const group = screen.getByText("Other routes").closest("li")!;
    expect(within(group).getAllByRole("listitem")).toHaveLength(50);
    expect(within(group).getByText("Showing 50 of 120")).toBeTruthy();
    act(() => io.intersect());
    await waitFor(() => expect(within(group).getAllByRole("listitem")).toHaveLength(100));
    await userEvent.click(within(group).getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(within(group).getAllByRole("listitem")).toHaveLength(120));
    expect(within(group).queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("lists the founders you are not connected to 50 at a time instead of 15 and 'and N more'", async () => {
    api.personPath.mockResolvedValue(path({ portfolio_founders: manyFounders(130) }));
    renderCard();
    const summary = await screen.findByText("130 portfolio founders you are not connected to yet");
    const details = summary.closest("details")!;
    details.open = true;
    expect(within(details).getAllByRole("listitem")).toHaveLength(50);
    expect(within(details).queryByText(/and \d+ more/)).toBeNull();
    await userEvent.click(within(details).getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(within(details).getAllByRole("listitem")).toHaveLength(100));
  });
});
