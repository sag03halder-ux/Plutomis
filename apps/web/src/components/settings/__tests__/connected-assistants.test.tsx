// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const h = vi.hoisted(() => ({ list: vi.fn(), revoke: vi.fn(), revokeAll: vi.fn() }));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock("@/lib/api/connected-assistants-api", () => ({ connectedAssistantsApi: { list: () => h.list(), revoke: (id: string) => h.revoke(id), revokeAll: () => h.revokeAll() } }));

import { ConnectedAssistantsCard } from "../ConnectedAssistantsCard";

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ConnectedAssistantsCard /></QueryClientProvider>);
const claude = { clientId: "c1", clientName: "Claude", redirectHost: "claude.ai", scopes: ["openid", "email"], firstConnectedAt: "2026-12-01T10:00:00.000Z", lastTokenIssuedAt: "2026-12-04T10:00:00.000Z", refreshTokenActive: true, clientDisabled: false };
const sneaky = { ...claude, clientId: "c2", clientName: "<img src=x onerror=alert(1)>Claude", redirectHost: "evil.example" };

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Settings > Account > Connected AI assistants", () => {
  it("shows an empty state when nothing is connected", async () => {
    h.list.mockResolvedValue([]);
    mount();
    expect(await screen.findByTestId("connected-assistants-empty")).toHaveTextContent("No AI assistant is connected");
    expect(screen.queryByText("Disconnect all")).toBeNull();
  });
  it("lists each assistant with its name as plain text and the redirect host beside it", async () => {
    h.list.mockResolvedValue([claude, sneaky]);
    const { container } = mount();
    expect(await screen.findByText("claude.ai")).toBeInTheDocument();
    expect(screen.getByText("evil.example")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>Claude/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Revoke/ })).toHaveLength(2);
    expect(screen.getByText("Disconnect all")).toBeInTheDocument();
  });
  it("shows what each assistant may do: Can read, or Can read and make changes", async () => {
    h.list.mockResolvedValue([
      { ...claude, clientId: "c1", scopes: ["openid", "offline_access", "plutomis:read"] },
      { ...claude, clientId: "c2", clientName: "ChatGPT", redirectHost: "chatgpt.com", scopes: ["openid", "plutomis:read", "plutomis:write"] },
      { ...claude, clientId: "c3", clientName: "Old", redirectHost: "old.example", scopes: ["openid", "offline_access"] },
    ]);
    mount();
    await screen.findByText("chatgpt.com");
    const labels = screen.getAllByTestId("connected-assistant-access").map((el) => el.textContent);
    expect(labels).toEqual(["Can read", "Can read and make changes", "Cannot read or change anything"]);
    for (const l of labels) expect(l).not.toMatch(/[\u2013\u2014]/);
  });
  it("asks for confirmation, then revokes that client only", async () => {
    h.list.mockResolvedValue([claude]);
    h.revoke.mockResolvedValue({ success: true });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Revoke/ }));
    expect(await screen.findByText(/Disconnect "Claude" \(claude.ai\)\?/)).toBeInTheDocument();
    expect(h.revoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(h.revoke).toHaveBeenCalledWith("c1"));
  });
  it("shows an error with a retry when the list cannot be loaded", async () => {
    h.list.mockRejectedValue(new Error("boom"));
    mount();
    expect(await screen.findByText("Connected assistants could not be loaded")).toBeInTheDocument();
  });
});
