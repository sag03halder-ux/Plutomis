// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { orgFixture } from "@/components/org/__tests__/fixtures";
import type { OrgSummary } from "@/lib/api/org-api";

const state = vi.hoisted(() => ({ org: null as unknown, workspaces: [] as { id: string; name: string }[] }));
vi.mock("@/hooks/useOrg", () => ({ useOrg: () => ({ data: state.org, isLoading: false, isError: false }) }));
vi.mock("@/contexts/WorkspaceContext", () => ({
  useWorkspace: () => ({
    workspace: state.workspaces[0] ?? null,
    workspaces: state.workspaces,
    isLoading: false,
    setWorkspace: vi.fn(),
    createWorkspace: vi.fn(),
  }),
}));

import { SidebarProvider } from "@/components/ui/sidebar";
import { WorkspaceSelector } from "../workspace-selector";

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", RO);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
});
afterEach(() => cleanup());

async function open(org: OrgSummary | null, workspaces = [{ id: "w1", name: "Sales" }, { id: "w2", name: "Support" }]) {
  state.org = org;
  state.workspaces = workspaces;
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <SidebarProvider>
        <WorkspaceSelector />
      </SidebarProvider>
    </MemoryRouter>,
  );
  await user.click(screen.getAllByRole("button")[0]!);
  return user;
}

describe("workspace switcher", () => {
  it("owners and admins can add a workspace", async () => {
    for (const role of ["owner", "admin"] as const) {
      await open(orgFixture(role));
      expect(await screen.findByText("Add workspace")).toBeTruthy();
      expect(screen.queryByTestId("switcher-ask-admin")).toBeNull();
      cleanup();
    }
  });

  it("a member picks from their workspaces and sees 'ask an admin' instead of Add workspace", async () => {
    await open(orgFixture("member"));
    expect(await screen.findByText("Support")).toBeTruthy();
    expect(screen.queryByText("Add workspace")).toBeNull();
    expect(screen.getByTestId("switcher-ask-admin").textContent).toBe("Need another workspace? Ask an admin.");
  });

  it("a member with no workspace yet is told to ask an admin, with no way to create one", async () => {
    await open(orgFixture("member"), []);
    expect(await screen.findByTestId("switcher-ask-admin")).toBeTruthy();
    expect(screen.queryByText("Create your first workspace")).toBeNull();
  });

  it("while the organization is not known the switcher is exactly today's", async () => {
    await open(null);
    expect(await screen.findByText("Add workspace")).toBeTruthy();
  });
});
