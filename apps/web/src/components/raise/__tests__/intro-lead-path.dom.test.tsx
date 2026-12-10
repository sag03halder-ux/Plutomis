// @vitest-environment jsdom
/** The Intro path card also takes a saved lead (the Raise pipeline has leads, not CRM people): it asks the lead route, and still asks the person route for a person. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const api = vi.hoisted(() => ({ personPath: vi.fn(), leadPath: vi.fn() }));
// the Funding suite answer (suite access): on unless a test turns it off
const fundingSuite = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => ({ enabled: fundingSuite.enabled, loading: false }) }));
vi.mock("@/lib/api/fundraising-intro-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/fundraising-intro-api")>()), fundraisingIntroApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { IntroPathCard } from "@/components/crm/IntroPathCard";

const none = { investor: false as const };
const mount = (props: { personId?: string; leadId?: string }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><IntroPathCard {...props} canWrite /></MemoryRouter></QueryClientProvider>);
};
beforeEach(() => { api.personPath.mockReset().mockResolvedValue(none); api.leadPath.mockReset().mockResolvedValue(none); });
afterEach(cleanup);

describe("IntroPathCard with a lead", () => {
  it("asks the lead route for a lead", async () => {
    mount({ leadId: "L9" });
    await vi.waitFor(() => expect(api.leadPath).toHaveBeenCalledWith("L9", expect.anything()));
    expect(api.personPath).not.toHaveBeenCalled();
  });
  it("asks the person route for a person, as before", async () => {
    mount({ personId: "P9" });
    await vi.waitFor(() => expect(api.personPath).toHaveBeenCalledWith("P9", expect.anything()));
    expect(api.leadPath).not.toHaveBeenCalled();
  });
  it("asks nothing and shows nothing with neither", () => {
    mount({});
    expect(api.leadPath).not.toHaveBeenCalled();
    expect(api.personPath).not.toHaveBeenCalled();
    expect(screen.queryByTestId("intro-path-card")).toBeNull();
  });
});
