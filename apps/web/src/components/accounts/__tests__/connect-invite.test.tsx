// @vitest-environment jsdom
/**
 * "Send connect link" on the Accounts page: the dialog makes a link and shows it once with Copy, a seat refusal shows the server's words, and
 * the "Connect links" list shows each link's state with Revoke only while it can still be used.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const api = vi.hoisted(() => ({ createConnectInvite: vi.fn(), listConnectInvites: vi.fn(), revokeConnectInvite: vi.fn() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: api }));
vi.mock("sonner", () => ({ toast }));

import { ConnectInviteDialog } from "../ConnectInviteDialog";
import { ConnectInvitesSection } from "../ConnectInvitesSection";
import { effectiveStatus } from "../connect-invite-model";

const URL_ONCE = "https://app.plutomis.com/connect-linkedin/tok_abcdefghijklmnopqrstuvwxyz";
const CREATED = { id: "inv-1", url: URL_ONCE, label: "Priya", status: "pending", expires_at: "2030-01-04T10:00:00.000Z", created_at: "2030-01-01T10:00:00.000Z" };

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

describe("Send connect link dialog", () => {
  it("creates a link with the label and expiry, shows it once, and Copy copies it", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    api.createConnectInvite.mockResolvedValue({ data: { success: true, invite: CREATED }, error: null });
    const onCreated = vi.fn();
    render(<ConnectInviteDialog open onOpenChange={() => {}} workspaceId="ws-1" onCreated={onCreated} />);

    expect(screen.getByText("The account will be connected to this workspace and use a seat.")).toBeTruthy();
    await user.type(screen.getByLabelText(/Who is it for\?/), "Priya");
    await user.click(screen.getByRole("combobox", { name: "Link works for" }));
    await user.click(await screen.findByRole("option", { name: "7 days" }));
    await user.click(screen.getByRole("button", { name: "Create link" }));

    await waitFor(() => expect(api.createConnectInvite).toHaveBeenCalledWith({ workspace_id: "ws-1", expires_in_hours: 168, label: "Priya" }));
    const link = (await screen.findByLabelText("Connect link")) as HTMLInputElement;
    expect(link.value).toBe(URL_ONCE);
    expect(link.readOnly).toBe(true);
    expect(screen.getByText(/Works once\. Expires .+\. Copy it now; you can always make a new one\./)).toBeTruthy();
    expect(onCreated).toHaveBeenCalledWith(CREATED);

    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith(URL_ONCE);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("defaults to 3 days and no label", async () => {
    api.createConnectInvite.mockResolvedValue({ data: { success: true, invite: CREATED }, error: null });
    render(<ConnectInviteDialog open onOpenChange={() => {}} workspaceId="ws-1" onCreated={() => {}} />);
    expect(screen.getByRole("combobox", { name: "Link works for" }).textContent).toContain("3 days");
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await waitFor(() => expect(api.createConnectInvite).toHaveBeenCalledWith({ workspace_id: "ws-1", expires_in_hours: 72 }));
  });

  it("a seat refusal shows the server's message and no link", async () => {
    api.createConnectInvite.mockResolvedValue({ data: null, error: { code: "seat_limit_reached", message: "Every seat in your organization is in use. Buy a seat to connect another account." } });
    render(<ConnectInviteDialog open onOpenChange={() => {}} workspaceId="ws-1" onCreated={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Every seat in your organization is in use. Buy a seat to connect another account.");
    expect(screen.queryByLabelText("Connect link")).toBeNull();
  });
});

describe("Connect links list", () => {
  const future = "2030-01-04T10:00:00.000Z";
  const invites = [
    { id: "a", label: "Priya", status: "pending", expires_at: future, created_at: "2030-01-01T10:00:00.000Z", created_by_name: "Sam", account_name: null, refusal_message: null },
    { id: "b", label: null, status: "connected", expires_at: future, created_at: "2030-01-01T10:00:00.000Z", created_by_name: "Sam", account_name: "Priya Sharma", refusal_message: null },
    { id: "c", label: "Old", status: "refused", expires_at: future, created_at: "2030-01-01T10:00:00.000Z", created_by_name: "Sam", account_name: null, refusal_message: "This LinkedIn account is already connected in another organization." },
  ];

  it("shows nothing when there are no links", async () => {
    api.listConnectInvites.mockResolvedValue({ data: { success: true, invites: [] }, error: null });
    const { container } = render(<ConnectInvitesSection workspaceId="ws-1" reloadKey={0} />);
    await waitFor(() => expect(api.listConnectInvites).toHaveBeenCalledWith("ws-1"));
    expect(container.textContent).toBe("");
  });

  it("lists each link with its state; Revoke only for a link that still works, then reloads", async () => {
    api.listConnectInvites.mockResolvedValue({ data: { success: true, invites }, error: null });
    api.revokeConnectInvite.mockResolvedValue({ data: { success: true }, error: null });
    render(<ConnectInvitesSection workspaceId="ws-1" reloadKey={0} />);
    const list = await screen.findByRole("list", { name: "Connect links" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain("Not opened yet");
    expect(rows[1].textContent).toContain("No label");
    expect(rows[1].textContent).toContain("Connected Priya Sharma");
    expect(rows[2].textContent).toContain("already connected in another organization");
    expect(screen.getAllByRole("button", { name: /Revoke/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Revoke link Priya" }));
    await waitFor(() => expect(api.revokeConnectInvite).toHaveBeenCalledWith("a", "ws-1"));
    await waitFor(() => expect(api.listConnectInvites).toHaveBeenCalledTimes(2));
  });

  it("a waiting link past its time counts as expired", () => {
    expect(effectiveStatus({ status: "pending", expires_at: "2020-01-01T00:00:00.000Z" })).toBe("expired");
    expect(effectiveStatus({ status: "opened", expires_at: "2999-01-01T00:00:00.000Z" })).toBe("opened");
  });
});
