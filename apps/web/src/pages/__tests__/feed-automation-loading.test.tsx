// @vitest-environment jsdom
/** While the workspace and the account list are still loading the page shows its skeleton, never "No LinkedIn account connected". */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const ws = vi.hoisted(() => ({ value: { workspaceId: null as string | null, isLoading: false } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ws.value }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: { listLinkedInAccounts: vi.fn(async () => ({ data: [], error: null })) } }));
vi.mock("@/lib/api/feed-api", () => ({ feedApi: { listSettings: vi.fn(async () => ({ data: [], error: null })) } }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: { listLeadSheets: vi.fn(async () => ({ data: [], error: null })) } }));
vi.mock("@/lib/api/engagement-api", async (orig) => ({ ...(await orig<any>()), engagementApi: { status: vi.fn(async () => []) } }));

import FeedAutomationPage from "@/pages/FeedAutomation";

beforeEach(() => { (globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }; });
afterEach(cleanup);
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><FeedAutomationPage /></MemoryRouter></QueryClientProvider>);

describe("Engagement page loading", () => {
  it("shows the skeleton, not the empty state, before the workspace is known (was: 'No LinkedIn account connected' for a moment)", () => {
    ws.value = { workspaceId: null, isLoading: false };
    mount();
    expect(screen.getByLabelText("Loading engagement")).toBeTruthy();
    expect(screen.queryByText("No LinkedIn account connected")).toBeNull();
  });
  it("shows the skeleton while the workspace itself is loading", () => {
    ws.value = { workspaceId: null, isLoading: true };
    mount();
    expect(screen.getByLabelText("Loading engagement")).toBeTruthy();
  });
  it("shows the empty state only once the workspace and the answers are in and there really is no account", async () => {
    ws.value = { workspaceId: "w1", isLoading: false };
    mount();
    expect(await screen.findByText("No LinkedIn account connected")).toBeTruthy();
    await waitFor(() => expect(screen.queryByLabelText("Loading engagement")).toBeNull());
  });
});
