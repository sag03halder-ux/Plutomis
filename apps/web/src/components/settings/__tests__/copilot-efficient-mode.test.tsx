// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const h = vi.hoisted(() => ({ view: {} as any, save: vi.fn(), toastError: vi.fn(), toastOk: vi.fn() }));

vi.mock("sonner", () => ({ toast: { error: h.toastError, success: h.toastOk, message: vi.fn() } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("../ProactiveSettings", () => ({ ProactiveSettings: () => null }));
vi.mock("@/lib/api/copilot-api", () => ({ copilotApi: { settings: () => Promise.resolve(h.view), saveSettings: (p: any) => h.save(p) } }));

import CopilotSettings from "../CopilotSettings";

const view = (over: any = {}, can = true) => ({
  settings: { name: "Pluto", enabled: true, daily_call_budget: 300, modes: { leads: "suggest" }, ai_marking: true, efficient_mode: false, revision: 3, exists: true, ...over },
  usage: { used: 10, budget: 300, remaining: 290, exhausted: false, resets_at: "2026-11-06T00:00:00Z" },
  can_edit: can, role: can ? "owner" : "member", domains: [{ key: "leads", label: "Lead sheets" }], limits: { name_max: 24, budget: { min: 20, max: 5000, default: 300 } },
});
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CopilotSettings /></QueryClientProvider>);
const sw = () => screen.findByRole("switch", { name: "Efficient mode on or off" });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => { vi.clearAllMocks(); h.view = view(); h.save.mockResolvedValue({ settings: h.view.settings, usage: h.view.usage }); });
afterEach(cleanup);

describe("Settings, Pluto: Efficient mode", () => {
  it("is off by default and says in plain words what it does", async () => {
    mount();
    expect(await sw()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Efficient mode is off")).toBeInTheDocument();
    expect(screen.getByText(/Answers should stay the same/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/—/);
  });
  it("shows on when the workspace has it on", async () => {
    h.view = view({ efficient_mode: true });
    mount();
    expect(await sw()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Efficient mode is on")).toBeInTheDocument();
  });
  it("turning it on enables Save, and the save sends efficient_mode with the revision", async () => {
    mount();
    const user = userEvent.setup();
    const save = await screen.findByRole("button", { name: /Saved/ });
    expect(save).toBeDisabled();
    await user.click(await sw());
    const btn = await screen.findByRole("button", { name: /Save changes/ });
    expect(btn).toBeEnabled();
    await user.click(btn);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save.mock.calls[0][0]).toMatchObject({ efficient_mode: true, revision: 3 });
    await waitFor(() => expect(h.toastOk).toHaveBeenCalled());
  });
  it("saving another setting does not send efficient_mode at all", async () => {
    mount();
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Name");
    await user.clear(name); await user.type(name, "Jarvis");
    await user.click(await screen.findByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save.mock.calls[0][0]).not.toHaveProperty("efficient_mode");
  });
  it("Discard puts the switch back", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(await sw());
    expect(await sw()).toHaveAttribute("aria-checked", "true");
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await sw()).toHaveAttribute("aria-checked", "false");
  });
  it("a failed save shows the error and keeps the choice", async () => {
    h.save.mockRejectedValue(new Error("Efficient mode needs database migration 107."));
    mount();
    const user = userEvent.setup();
    await user.click(await sw());
    await user.click(await screen.findByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("Efficient mode needs database migration 107."));
    expect(await sw()).toHaveAttribute("aria-checked", "true");
  });
  it("a member can read it but not change it: the switch is disabled and there is no Save button", async () => {
    h.view = view({ efficient_mode: true }, false);
    mount();
    expect(await sw()).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Save changes|Saved/ })).toBeNull();
    expect(screen.getByText("Only owners and admins can change these settings")).toBeInTheDocument();
  });
});
