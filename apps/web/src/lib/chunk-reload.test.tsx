// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { installChunkReload, isChunkLoadError, reloadOnceForNewVersion } from "./chunk-reload";
import { ErrorBoundary } from "@/components/ErrorBoundary";

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("chunk reload after a deploy", () => {
  it("recognises the browsers' messages for a missing page file", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://app.plutomis.com/assets/FunnelTab-BnIux-wu.js"))).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });

  it("reloads once, then not again within a minute (no loop), then again later", () => {
    const s = store();
    const reload = vi.fn();
    expect(reloadOnceForNewVersion(1_000_000, s, reload)).toBe(true);
    expect(reloadOnceForNewVersion(1_030_000, s, reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadOnceForNewVersion(1_100_000, s, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("still reloads when storage is unavailable", () => {
    const reload = vi.fn();
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(reloadOnceForNewVersion(5, broken, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("vite:preloadError is handled without the default error", () => {
    const handlers: Record<string, (e: Event) => void> = {};
    installChunkReload({ addEventListener: (t: string, h: any) => { handlers[t] = h; } } as any);
    const e = new Event("vite:preloadError", { cancelable: true });
    const spy = vi.spyOn(e, "preventDefault");
    // storage in jsdom works; the reload itself is jsdom's no-op
    handlers["vite:preloadError"]!(e);
    expect(spy).toHaveBeenCalled();
  });

  it("the error boundary shows an 'updated, reload' notice for a missing page file, not a crash", () => {
    const Boom = () => { throw new TypeError("Failed to fetch dynamically imported module: https://x/assets/CampaignBotTab-0Lb6Sai-.js"); };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<MemoryRouter><ErrorBoundary routeKey="/a"><Boom /></ErrorBoundary></MemoryRouter>);
    expect(screen.getByTestId("new-version-notice")).toBeTruthy();
    expect(screen.getByText("Plutomis was updated")).toBeTruthy();
    expect(screen.queryByText("Something went wrong on this page")).toBeNull();
    err.mockRestore();
    cleanup();
  });
});
