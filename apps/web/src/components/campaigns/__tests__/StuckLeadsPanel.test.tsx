// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { installBrowserStubs } from "./jsdom-stubs";

const api = vi.hoisted(() => ({ stuck: vi.fn() }));
vi.mock("@/lib/api/campaign-overview-api", () => ({
  campaignOverviewApi: { stuck: api.stuck },
  campaignOverviewKeys: { stuck: (w: string | null, c: string) => ["campaign-overview", w, "stuck", c] },
}));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));

import { StuckLeadsPanel } from "../StuckLeadsPanel";

beforeAll(installBrowserStubs);
beforeEach(() => api.stuck.mockReset());
afterEach(cleanup);

function mount() {
  const onOpenAudience = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <StuckLeadsPanel campaignId="camp-1" onOpenAudience={onOpenAudience} />
    </QueryClientProvider>,
  );
  return { onOpenAudience };
}

describe("StuckLeadsPanel", () => {
  it("asks for the campaign's stuck leads and shows a loading state first", async () => {
    let release: (v: unknown) => void = () => {};
    api.stuck.mockReturnValue(new Promise((r) => (release = r)));
    mount();
    expect(screen.getByLabelText("Checking for stuck leads")).toBeTruthy();
    await waitFor(() => expect(api.stuck).toHaveBeenCalledWith("camp-1", expect.anything()));
    release({ total: 0, groups: [] });
    expect(await screen.findByText("No stuck leads right now.")).toBeTruthy();
  });
  it("groups the leads, shows samples, and opens the audience on that status", async () => {
    api.stuck.mockResolvedValue({
      total: 7,
      groups: [
        { code: "no_reply", status: "messaged", label: "Waiting for a reply for over 14 days", count: 5, samples: [{ name: "Ada" }, { name: "Grace" }] },
        { code: "queued", status: "initialized", label: "Queued for too long", count: 2, samples: [{ name: "Alan" }, { name: "Linus" }] },
      ],
    });
    const { onOpenAudience } = mount();
    expect(await screen.findByText("(7)")).toBeTruthy();
    expect(screen.getByText("Ada, Grace and 3 more")).toBeTruthy();
    expect(screen.getByText("Alan, Linus")).toBeTruthy();
    expect(screen.getByText(/waiting for a reply for over 14 days/i)).toBeTruthy();
    await userEvent.click(screen.getAllByRole("button", { name: /View leads/ })[0]);
    expect(onOpenAudience).toHaveBeenCalledWith("messaged");
  });
  it("is good news when nothing is stuck", async () => {
    api.stuck.mockResolvedValue({ total: 0, groups: [] });
    mount();
    expect(await screen.findByText("No stuck leads right now.")).toBeTruthy();
  });
  it("shows an error as an error, with Retry", async () => {
    api.stuck.mockRejectedValue(new Error("boom"));
    mount();
    expect(await screen.findByText("Could not check for stuck leads.")).toBeTruthy();
    api.stuck.mockResolvedValue({ total: 0, groups: [] });
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No stuck leads right now.")).toBeTruthy();
  });
});
