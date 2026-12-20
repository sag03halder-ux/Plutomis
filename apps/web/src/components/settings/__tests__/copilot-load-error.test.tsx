// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const h = vi.hoisted(() => ({ settings: vi.fn() }));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("../ProactiveSettings", () => ({ ProactiveSettings: () => null }));
vi.mock("@/lib/api/copilot-api", () => ({ copilotApi: { settings: () => h.settings(), saveSettings: vi.fn() } }));

import CopilotSettings from "../CopilotSettings";

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CopilotSettings /></QueryClientProvider>);

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

describe("Settings, Pluto: when the settings cannot be loaded", () => {
  it("shows the error alert, not an endless loading skeleton", async () => {
    h.settings.mockRejectedValue(new Error("boom"));
    const { container } = mount();
    expect(await screen.findByText("Could not load Pluto settings")).toBeInTheDocument();
    expect(screen.getByText("Try again in a moment.")).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });
  it("still shows the loading skeleton while the request is running", async () => {
    h.settings.mockReturnValue(new Promise(() => {}));
    const { container } = mount();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText("Could not load Pluto settings")).toBeNull();
  });
});
