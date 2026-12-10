// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const api = vi.hoisted(() => ({ moveLinkedInAccount: vi.fn() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: api }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" } }) }));
vi.mock("@/contexts/WorkspaceContext", () => ({
  useWorkspace: () => ({
    workspaceId: "ws-source",
    workspaces: [
      { id: "ws-source", name: "Agency", owner_user_id: "me" },
      { id: "ws-own", name: "Second brand", owner_user_id: "me" },
      { id: "ws-theirs", name: "Client workspace", owner_user_id: "someone-else" },
    ],
  }),
}));
vi.mock("sonner", () => ({ toast }));

import { MoveAccountDialog } from "../MoveAccountDialog";
import { blockerItemLines, movedParts, movedSummary } from "../move-model";

const COUNTS = { campaigns: 3, leads: 5208, leadSheets: 12, feedAutomationSettings: 0, scheduledPosts: 2, generatedPosts: 0, feedActivity: 0, otherRecords: 0 };
const ACCOUNT = { id: "acc-1", name: "Account One" };

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", RO);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

function setup() {
  const onClose = vi.fn();
  const onMoved = vi.fn();
  render(<MoveAccountDialog account={ACCOUNT} fromWorkspaceId="ws-source" onClose={onClose} onMoved={onMoved} />);
  return { onClose, onMoved };
}
async function choose(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "Target workspace" }));
  await user.click(await screen.findByRole("option", { name }));
  return user;
}

describe("the wording", () => {
  it("lists only what is not zero, with thousands separators and singular forms", () => {
    expect(movedParts(COUNTS)).toEqual(["3 campaigns", "5,208 leads", "12 lists", "2 scheduled posts"]);
    expect(movedParts({ ...COUNTS, campaigns: 1, leads: 1, leadSheets: 1, scheduledPosts: 0 })).toEqual(["1 campaign", "1 lead", "1 list"]);
    expect(movedSummary({ ...COUNTS, scheduledPosts: 0 })).toBe("Moved with it: 3 campaigns, 5,208 leads, 12 lists.");
    expect(movedSummary({ campaigns: 0, leads: 0, leadSheets: 0, feedAutomationSettings: 0, scheduledPosts: 0 })).toBe("Nothing else was attached to it.");
  });
  it("names what a blocker lists", () => {
    expect(blockerItemLines({ code: "shared_campaign", message: "x", items: [{ id: "c1", name: "Spring push", otherAccounts: [{ id: "a2", name: "Account Two" }] }] })).toEqual(["Spring push, also uses Account Two"]);
    expect(blockerItemLines({ code: "used_by_other_features", message: "x", items: [{ table: "email_campaigns", what: "email sequences", count: 1200 }] })).toEqual(["email sequences (1,200)"]);
  });
});

describe("the confirm dialog", () => {
  it("offers only other workspaces you own, and asks for a preview (writes nothing) when one is chosen", async () => {
    api.moveLinkedInAccount.mockResolvedValue({ data: { success: true, dryRun: true, canMove: true, blockers: [], willMove: COUNTS, staysBehind: {}, copied: { suppressions: 0 } }, error: null });
    setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Target workspace" }));
    expect(screen.getByRole("option", { name: "Second brand" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Agency" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Client workspace" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "Second brand" }));
    expect(await screen.findByText(/This will move:/)).toBeTruthy();
    expect(screen.getByText("3 campaigns, 5,208 leads, 12 lists, 2 scheduled posts.")).toBeTruthy();
    expect(api.moveLinkedInAccount).toHaveBeenCalledTimes(1);
    expect(api.moveLinkedInAccount).toHaveBeenCalledWith({ account_id: "acc-1", target_workspace_id: "ws-own", dry_run: true });
  });

  it("moves only when the Move button is pressed, then shows the real counts from the response", async () => {
    api.moveLinkedInAccount
      .mockResolvedValueOnce({ data: { success: true, dryRun: true, canMove: true, blockers: [], willMove: COUNTS, staysBehind: { bookings: 2 }, copied: { suppressions: 4 } }, error: null })
      .mockResolvedValueOnce({ data: { success: true, moved: { ...COUNTS, leads: 5207 } }, error: null });
    const { onClose, onMoved } = setup();
    const user = await choose("Second brand");
    await screen.findByText(/This will move:/);
    expect(screen.getByText(/2 meetings/)).toBeTruthy();
    expect(screen.getByText(/4 do-not-contact entries are copied/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(api.moveLinkedInAccount).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Move account" }));
    await waitFor(() => expect(onMoved).toHaveBeenCalled());
    expect(api.moveLinkedInAccount).toHaveBeenLastCalledWith({ account_id: "acc-1", target_workspace_id: "ws-own" });
    expect(toast.success).toHaveBeenCalledWith("Account One moved to Second brand.", { description: "Moved with it: 3 campaigns, 5,207 leads, 12 lists, 2 scheduled posts." });
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the blockers and keeps Move disabled", async () => {
    api.moveLinkedInAccount.mockResolvedValue({
      data: {
        success: true,
        dryRun: true,
        canMove: false,
        willMove: COUNTS,
        blockers: [{ code: "shared_campaign", message: "1 campaign also uses another LinkedIn account. Remove this account from it, or give it only this account, then try again.", items: [{ id: "c1", name: "Spring push", otherAccounts: [{ id: "a2", name: "Account Two" }] }] }],
      },
      error: null,
    });
    setup();
    await choose("Second brand");
    expect(await screen.findByText("This account cannot be moved yet. Nothing has been changed.")).toBeTruthy();
    expect(screen.getByText(/also uses another LinkedIn account/)).toBeTruthy();
    expect(screen.getByText("Spring push, also uses Account Two")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Move account" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/This will move:/)).toBeNull();
  });

  it("shows the specific error when the move is refused, and stays open", async () => {
    api.moveLinkedInAccount
      .mockResolvedValueOnce({ data: { success: true, dryRun: true, canMove: true, blockers: [], willMove: COUNTS }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "This LinkedIn account is already connected in the target workspace. Nothing was moved.", code: "already_connected_in_target" } });
    const { onClose, onMoved } = setup();
    const user = await choose("Second brand");
    await screen.findByText(/This will move:/);
    await user.click(screen.getByRole("button", { name: "Move account" }));
    expect(await screen.findByText("This LinkedIn account is already connected in the target workspace. Nothing was moved.")).toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says so when the preview itself cannot be read", async () => {
    api.moveLinkedInAccount.mockResolvedValue({ data: null, error: { message: "Account not found" } });
    setup();
    await choose("Second brand");
    expect(await screen.findByText("Account not found")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Move account" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("uses no em dash anywhere in its text", async () => {
    api.moveLinkedInAccount.mockResolvedValue({ data: { success: true, dryRun: true, canMove: true, blockers: [], willMove: COUNTS, staysBehind: { bookings: 1, files: 3 }, copied: { suppressions: 1 } }, error: null });
    setup();
    await choose("Second brand");
    await screen.findByText(/This will move:/);
    expect(document.body.textContent).not.toMatch(/[—–]/);
  });
});
