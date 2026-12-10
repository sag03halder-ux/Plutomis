// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { PathSignals } from "@/lib/guides/path";
import { EMPTY_SIGNALS } from "@/lib/guides/path";
import { personKey } from "@/lib/guides/progress";

/** The welcome dialog: shown once, only to a brand new workspace, only on Today, and closing it any way means it never comes back. */

let signals: PathSignals = EMPTY_SIGNALS;
let user: { id: string } | null = { id: "u1" };
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user }) }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "w1" }) }));
vi.mock("@/hooks/useGuidePath", () => ({ usePathSignals: () => ({ signals, loading: false }) }));

const NEW: PathSignals = { ...EMPTY_SIGNALS, linkedin: { total: 0, active: 0 }, campaigns: { total: 0, withSequence: 0, started: 0 } };

async function mount(path = "/") {
  const { WelcomeDialog } = await import("../WelcomeDialog");
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="*" element={<><WelcomeDialog /><div>page</div></>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => { localStorage.clear(); signals = NEW; user = { id: "u1" }; });
afterEach(() => { cleanup(); document.body.innerHTML = ""; });

describe("WelcomeDialog", () => {
  it("shows to a brand new workspace on Today, with the three ways in", async () => {
    await mount("/");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("What do you want to do first?");
    const links = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links).toEqual(expect.arrayContaining(["/accounts?guide=accounts", "/lists?guide=lists", "/copilot?guide=copilot", "/guides"]));
  });

  it("does not show on another screen", async () => {
    await mount("/campaigns");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not show to someone who already has an account or a campaign", async () => {
    signals = { ...NEW, linkedin: { total: 1, active: 1 } };
    await mount("/");
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    signals = { ...NEW, campaigns: { total: 1, withSequence: 0, started: 0 } };
    await mount("/");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not show when the workspace could not be read: never on a guess", async () => {
    signals = EMPTY_SIGNALS;
    await mount("/");
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    signals = { ...NEW, campaigns: null };
    await mount("/");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not show when nobody is signed in", async () => {
    user = null;
    await mount("/");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Not now closes it, remembers it, and it does not come back", async () => {
    const first = await mount("/");
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(JSON.parse(localStorage.getItem(personKey("u1"))!).welcomeSeen).toBe(true);
    first.unmount();
    await mount("/");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Escape closes it for good", async () => {
    await mount("/");
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(JSON.parse(localStorage.getItem(personKey("u1"))!).welcomeSeen).toBe(true);
  });

  it("choosing a path also counts as seen", async () => {
    await mount("/");
    await userEvent.click(await screen.findByRole("link", { name: /Connect LinkedIn/ }));
    expect(JSON.parse(localStorage.getItem(personKey("u1"))!).welcomeSeen).toBe(true);
  });

  it("is once per person: another person on the same browser still sees it", async () => {
    const first = await mount("/");
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    first.unmount();
    user = { id: "u2" };
    await mount("/");
    expect(await screen.findByRole("dialog")).not.toBeNull();
  });

  it("a browser that blocks storage never breaks it: it still opens and closes", async () => {
    const real = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await mount("/");
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.restoreAllMocks();
    Storage.prototype.getItem = real;
  });
});
