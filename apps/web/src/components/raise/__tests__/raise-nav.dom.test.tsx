// @vitest-environment jsdom
/**
 * The Raise navigation follows the real route: the sidebar group (Raise home, Your round, Matches, Pipeline: the order of the steps) and the step bar
 * each light exactly one entry, and the round page does not light Raise home. The step bar says which steps are done, from the cockpit summary.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/hooks/useComms", () => ({ useUnreadTotal: () => 0 }));
vi.mock("@/hooks/useBotQueue", () => ({ useBotWaiting: () => ({ data: undefined }) }));
vi.mock("@/hooks/usePins", () => ({ usePins: () => ({ pins: [], unpin: vi.fn() }) }));
const api = vi.hoisted(() => ({ getRaiseSummary: vi.fn() }));
vi.mock("@/lib/api/funding-raise-api", () => ({ getRaiseSummary: api.getRaiseSummary }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));

import { NavMain } from "@/components/nav-main";
import { SidebarProvider } from "@/components/ui/sidebar";
import { sectionsForSuite } from "@/components/nav-config";
import { RaiseNav } from "@/components/raise/RaiseNav";
import { emptyProfileAnswer, mockSummary } from "@/lib/funding-raise-mock";

const funding = sectionsForSuite("funding", { funding: true });

function sidebarAt(path: string) {
  Object.defineProperty(window, "matchMedia", { writable: true, value: (q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false, onchange: null }) });
  return render(<MemoryRouter initialEntries={[path]}><SidebarProvider><NavMain sections={funding} currentPath={path} /></SidebarProvider></MemoryRouter>);
}
const current = (root: HTMLElement) => [...root.querySelectorAll('a[aria-current="page"]')].map((a) => a.textContent);

afterEach(cleanup);

describe("Raise sidebar group", () => {
  it("has Raise home, Your round, Matches and Pipeline, in the order of the steps", () => {
    const { container } = sidebarAt("/raise");
    const links = [...container.querySelectorAll("a")].filter((a) => (a.getAttribute("href") ?? "").startsWith("/raise")).map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([["Raise home", "/raise"], ["Your round", "/raise/profile"], ["Matches", "/raise/matches"], ["Pipeline", "/raise/pipeline"]]);
  });
  it.each([
    ["/raise", "Raise home"],
    ["/raise/matches", "Matches"],
    ["/raise/pipeline", "Pipeline"],
    ["/raise/profile", "Your round"],
  ])("%s lights only %s", (path, title) => {
    const { container } = sidebarAt(path);
    expect(current(container)).toEqual([title]);
  });
  it("the round page does not light Raise home", () => {
    const { container } = sidebarAt("/raise/profile");
    const home = within(container).getByText("Raise home").closest("a")!;
    expect(home.getAttribute("aria-current")).toBeNull();
  });
});

const navAt = (path: string) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><RaiseNav /></MemoryRouter></QueryClientProvider>);
};
const label = (a: Element) => (a.querySelector(".max-sm\\:hidden")?.textContent ?? a.textContent ?? "").replace(/\s*\((done|not done yet)\)$/, "");

describe("Raise step bar", () => {
  it.each([
    ["/raise", "Overview"],
    ["/raise/profile", "Your round"],
    ["/raise/matches", "Matches"],
    ["/raise/pipeline", "Pipeline"],
  ])("%s lights only %s", async (path, name) => {
    api.getRaiseSummary.mockResolvedValue(mockSummary());
    navAt(path);
    const nav = screen.getByRole("navigation", { name: "Raise" });
    const lit = [...nav.querySelectorAll('a[aria-current="page"]')];
    expect(lit).toHaveLength(1);
    expect(label(lit[0])).toContain(name);
  });

  it("shows the overview and the three steps in order, each a link", () => {
    api.getRaiseSummary.mockResolvedValue(mockSummary());
    navAt("/raise");
    const links = [...screen.getByRole("navigation", { name: "Raise" }).querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/raise", "/raise/profile", "/raise/matches", "/raise/pipeline"]);
  });

  it("marks the done steps from the summary and says one fact for each", async () => {
    api.getRaiseSummary.mockResolvedValue(mockSummary());
    navAt("/raise/matches");
    await waitFor(() => expect(screen.getByTestId("step-round").getAttribute("data-done")).toBe("true"));
    expect(screen.getByTestId("step-matches").getAttribute("data-done")).toBe("true");
    expect(screen.getByTestId("step-pipeline").getAttribute("data-done")).toBe("true");
    expect(screen.getByTestId("step-round-detail").textContent).toBe("Seed, $2M");
    expect(within(screen.getByTestId("step-round")).getByText("(done)")).toBeTruthy();
  });

  it("with no profile nothing is done and the first step says to start there", async () => {
    api.getRaiseSummary.mockResolvedValue(mockSummary({ profile: emptyProfileAnswer(), cuts: { total: 0, by_tier: [], by_fund_type: [], by_approach: [], by_pass_reason: [], by_stage: [] }, matches: { state: "needs_profile", counts: null, progress: { done: 0, total: 0 } } }));
    navAt("/raise");
    await waitFor(() => expect(screen.getByTestId("step-round-detail").textContent).toBe("Start here"));
    for (const id of ["round", "matches", "pipeline"]) expect(screen.getByTestId(`step-${id}`).getAttribute("data-done")).toBe("false");
  });

  it("still navigates when the summary cannot load (no facts, nothing marked done)", async () => {
    api.getRaiseSummary.mockRejectedValue(new Error("down"));
    navAt("/raise/pipeline");
    await waitFor(() => expect(api.getRaiseSummary).toHaveBeenCalled());
    expect(screen.getAllByRole("link")).toHaveLength(4);
    for (const id of ["round", "matches", "pipeline"]) expect(screen.getByTestId(`step-${id}`).getAttribute("data-done")).toBe("false");
  });
});
