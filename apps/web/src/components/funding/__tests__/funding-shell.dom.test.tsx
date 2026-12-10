// @vitest-environment jsdom
/**
 * The Funding suite shell in the browser: the switcher (two options, one pressed, a click reports the other), the gate (loading shows the loader, off
 * sends the person to Today, on renders the page), and the flag hook (a failed answer means off). The API is a recorder; nothing reaches a server.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { stubDom } from "@/components/funding/__tests__/dom-stubs";

const api = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("@/lib/api/funding-suite-api", () => ({ getFundingSuiteStatus: api.status }));
const ws = vi.hoisted(() => ({ id: "ws-1" as string | null }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: ws.id }) }));
vi.mock("@/components/PageLoader", () => ({ PageLoader: () => <div>loader</div> }));

import { SidebarProvider } from "@/components/ui/sidebar";
import { SuiteSwitcher } from "@/components/funding/SuiteSwitcher";
import { FundingGate } from "@/components/funding/FundingGate";
import { useFundingSuite } from "@/hooks/useFundingSuite";

function wrap(ui: React.ReactNode, at = "/raise") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/" element={<div>today page</div>} />
          <Route path="/raise" element={<FundingGate><div>raise page</div></FundingGate>} />
        </Routes>
        {ui}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.status.mockReset();
  ws.id = "ws-1";
});
beforeAll(() => stubDom());
afterEach(() => cleanup());

describe("SuiteSwitcher", () => {
  it("shows the current suite on the button, lists both suites in the menu and reports the other", async () => {
    const onChange = vi.fn();
    render(<SidebarProvider><SuiteSwitcher suite="outreach" onChange={onChange} /></SidebarProvider>);
    const button = screen.getByRole("button", { name: "Suite: Outreach. Change suite" });
    expect(button.textContent).toContain("LinkedIn and email");
    await userEvent.click(button);
    const outreach = await screen.findByRole("menuitemradio", { name: /Outreach/ });
    const funding = screen.getByRole("menuitemradio", { name: /Funding/ });
    expect(outreach.getAttribute("aria-checked")).toBe("true");
    expect(funding.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(outreach);
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Suite: Outreach. Change suite" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Funding/ }));
    expect(onChange).toHaveBeenCalledWith("funding");
  });
});

describe("FundingGate", () => {
  it("renders the page when the suite is on", async () => {
    api.status.mockResolvedValue({ enabled: true });
    wrap(null);
    expect(screen.getByText("loader")).toBeTruthy();
    expect(await screen.findByText("raise page")).toBeTruthy();
  });
  it("sends the person to Today when the suite is off", async () => {
    api.status.mockResolvedValue({ enabled: false });
    wrap(null);
    expect(await screen.findByText("today page")).toBeTruthy();
    expect(screen.queryByText("raise page")).toBeNull();
  });
  it("treats a failed answer as off", async () => {
    api.status.mockRejectedValue(new Error("boom"));
    wrap(null);
    expect(await screen.findByText("today page")).toBeTruthy();
  });
  it("waits for the workspace instead of bouncing a reload", async () => {
    ws.id = null;
    wrap(null);
    expect(screen.getByText("loader")).toBeTruthy();
    await waitFor(() => expect(api.status).not.toHaveBeenCalled());
    expect(screen.queryByText("today page")).toBeNull();
  });
});

describe("useFundingSuite", () => {
  function Probe() {
    const { enabled, loading } = useFundingSuite();
    return <div>{loading ? "loading" : enabled ? "on" : "off"}</div>;
  }
  it("is off while loading and on once the server says so", async () => {
    api.status.mockResolvedValue({ enabled: true });
    wrap(<Probe />, "/");
    expect(screen.getByText("loading")).toBeTruthy();
    expect(await screen.findByText("on")).toBeTruthy();
  });
});
