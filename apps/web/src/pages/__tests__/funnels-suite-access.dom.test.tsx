// @vitest-environment jsdom
/**
 * Suite access: the Fundraising tab of Funnels belongs to the Funding suite. Without it there is no tab, and ?tab=fundraising opens the Outreach funnel
 * (nothing of the fundraising pipeline is drawn or fetched).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const fundingSuite = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => ({ enabled: fundingSuite.enabled, loading: false }) }));
vi.mock("@/components/funnel/FunnelView", () => ({ FunnelView: () => <div data-testid="builtin-funnel" /> }));
vi.mock("@/components/funnel/FunnelLibrary", () => ({ FunnelLibrary: () => <div />, NewFunnelMenu: () => <div /> }));
vi.mock("@/components/funnel/FunnelCompare", () => ({ FunnelCompare: () => <div /> }));
vi.mock("@/components/funnel/FundraisingTab", () => ({ FundraisingTab: () => <div data-testid="fundraising-tab" /> }));

import FunnelsPage from "@/pages/Funnels";

const mount = (url: string) => render(<MemoryRouter initialEntries={[url]}><FunnelsPage /></MemoryRouter>);
afterEach(() => { cleanup(); fundingSuite.enabled = false; });

describe("Funnels and the Funding suite", () => {
  it("without the suite: no Fundraising tab, and ?tab=fundraising shows the Outreach funnel", () => {
    mount("/funnels?tab=fundraising");
    expect(screen.queryByRole("tab", { name: "Fundraising" })).toBeNull();
    expect(screen.queryByTestId("fundraising-tab")).toBeNull();
    expect(screen.getByTestId("builtin-funnel")).toBeTruthy();
  });
  it("with the suite: the tab is there and opens", () => {
    fundingSuite.enabled = true;
    mount("/funnels?tab=fundraising");
    expect(screen.getByRole("tab", { name: "Fundraising" })).toBeTruthy();
    expect(screen.getByTestId("fundraising-tab")).toBeTruthy();
  });
});
