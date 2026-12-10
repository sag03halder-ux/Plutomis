// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { stubRadixDom } from "./jsdom-setup";

const leads = vi.hoisted(() => ({ importPostEngagers: vi.fn() }));
const feed = vi.hoisted(() => ({ getPostEngagers: vi.fn() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: leads }));
vi.mock("@/lib/api/feed-api", () => ({ feedApi: feed }));
vi.mock("sonner", () => ({ toast }));

import PostEngagersTargetingTab from "../PostEngagersTargetingTab";

const ACCOUNT = { id: "acc-1", name: "Ada Account" };
const POST = "https://www.linkedin.com/posts/ada-launch-activity-7123456789012345678-abcd";
const ENGAGERS = [
  { id: "e1", name: "Grace Hopper", headline: "Rear Admiral", profile_url: "u1", network_distance: "2", reaction_type: "LIKE" },
  { id: "e2", name: "Alan Turing", headline: "Mathematician", profile_url: "u2", network_distance: "3", reaction_type: "" },
];

function renderTab(props: Partial<React.ComponentProps<typeof PostEngagersTargetingTab>> = {}) {
  const onLeadsImported = vi.fn();
  const utils = render(
    <MemoryRouter>
      <PostEngagersTargetingTab isLeadSheet leadSheetId="sheet-1" account={ACCOUNT} accounts={[ACCOUNT]} workspaceId="ws-1" onLeadsImported={onLeadsImported} {...props} />
    </MemoryRouter>,
  );
  return { ...utils, onLeadsImported };
}
const urlInput = () => screen.getByPlaceholderText("https://www.linkedin.com/posts/...");
const type = (v: string) => fireEvent.change(urlInput(), { target: { value: v } });

beforeAll(stubRadixDom);
beforeEach(() => {
  leads.importPostEngagers.mockReset();
  feed.getPostEngagers.mockReset();
  [toast, toast.success, toast.error, toast.info, toast.warning].forEach((f) => f.mockReset());
  feed.getPostEngagers.mockResolvedValue({ data: { items: ENGAGERS, total: 5 }, error: null });
  leads.importPostEngagers.mockResolvedValue({ data: {}, error: null });
});
afterEach(cleanup);

describe("PostEngagersTargetingTab", () => {
  it("keeps Find Engagers and Auto Import off without an account", () => {
    renderTab({ account: null });
    type(POST);
    expect((screen.getByRole("button", { name: /Find Engagers/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Auto Import/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps them off until a URL is typed", () => {
    renderTab();
    expect((screen.getByRole("button", { name: /Find Engagers/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Auto Import/ }) as HTMLButtonElement).disabled).toBe(true);
    type(POST);
    expect((screen.getByRole("button", { name: /Find Engagers/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("refuses a URL that is not a post", async () => {
    renderTab();
    type("https://www.linkedin.com/in/someone");
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    expect(toast.error).toHaveBeenCalledWith("Invalid LinkedIn post URL");
    expect(feed.getPostEngagers).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    expect(toast.error).toHaveBeenCalledWith("Invalid LinkedIn post URL");
    expect(leads.importPostEngagers).not.toHaveBeenCalled();
  });

  it("asks for a refresh when the workspace is missing", async () => {
    renderTab({ workspaceId: undefined });
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    expect(toast.error).toHaveBeenCalledWith("Workspace ID missing. Please refresh and try again.");
  });

  it("finds engagers and previews them", async () => {
    renderTab();
    type(`  ${POST}  `);
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    await waitFor(() => expect(feed.getPostEngagers).toHaveBeenCalledTimes(1));
    expect(feed.getPostEngagers).toHaveBeenCalledWith({ post_url: POST, account_id: "acc-1", limit: 100, workspace_id: "ws-1" });
    expect(await screen.findByText("Grace Hopper")).toBeTruthy();
    expect(screen.getByText("Alan Turing")).toBeTruthy();
    expect(screen.getByText("Showing 2 of 5 total engagers")).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Found 2 engagers of 5 total");
    expect(screen.getAllByText("LIKE")).toHaveLength(2);
  });

  it("says when nobody engaged and when the lookup fails", async () => {
    feed.getPostEngagers.mockResolvedValueOnce({ data: { items: [] }, error: null });
    renderTab();
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("No engagers found for this post"));
    feed.getPostEngagers.mockResolvedValueOnce({ data: null, error: { message: "rate limited" } });
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to find engagers", { description: "rate limited" }));
  });

  it("Import all uses the preview total, not the count box", async () => {
    const { onLeadsImported } = renderTab();
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Import all 5" }));
    await waitFor(() => expect(leads.importPostEngagers).toHaveBeenCalledTimes(1));
    expect(leads.importPostEngagers).toHaveBeenCalledWith({ target_count: 5, account_id: "acc-1", social_id: "7123456789012345678", lead_sheet_id: "sheet-1" });
    expect(toast.success).toHaveBeenCalledWith("Auto-import started", { description: "Importing up to 5 engagers" });
    expect(onLeadsImported).toHaveBeenCalledWith(0);
  });

  it("offers only the first 800 of a large preview", async () => {
    feed.getPostEngagers.mockResolvedValue({ data: { items: ENGAGERS, total: 2500 }, error: null });
    renderTab();
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Import first 800" }));
    await waitFor(() => expect(leads.importPostEngagers).toHaveBeenCalled());
    expect(leads.importPostEngagers.mock.calls[0][0].target_count).toBe(800);
  });

  it("Auto Import sends the count box, floored at 1 and capped at 800", async () => {
    renderTab();
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(leads.importPostEngagers).toHaveBeenCalledTimes(1));
    expect(leads.importPostEngagers).toHaveBeenLastCalledWith({ target_count: 100, account_id: "acc-1", social_id: "7123456789012345678", lead_sheet_id: "sheet-1" });
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "9999" } });
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(leads.importPostEngagers).toHaveBeenCalledTimes(2));
    expect(leads.importPostEngagers.mock.calls[1][0].target_count).toBe(800);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "" } });
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(leads.importPostEngagers).toHaveBeenCalledTimes(3));
    expect(leads.importPostEngagers.mock.calls[2][0].target_count).toBe(1);
  });

  it("needs a list to import into", async () => {
    renderTab({ leadSheetId: undefined, campaign: undefined });
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    expect(toast.error).toHaveBeenCalledWith("Account, URL, and lead sheet required");
    expect(leads.importPostEngagers).not.toHaveBeenCalled();
  });

  it("uses the campaign id when there is no lead sheet id", async () => {
    renderTab({ leadSheetId: undefined, campaign: { id: "camp-9" } });
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(leads.importPostEngagers).toHaveBeenCalled());
    expect(leads.importPostEngagers.mock.calls[0][0].lead_sheet_id).toBe("camp-9");
  });

  it("reports an auto-import failure", async () => {
    leads.importPostEngagers.mockResolvedValue({ data: null, error: { message: "quota" } });
    renderTab();
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Auto-import failed", { description: "quota" }));
  });

  it("drops the preview when the URL changes", async () => {
    renderTab();
    type(POST);
    await userEvent.click(screen.getByRole("button", { name: /Find Engagers/ }));
    await screen.findByText("Grace Hopper");
    type(POST + "x");
    expect(screen.queryByText("Grace Hopper")).toBeNull();
    expect(screen.queryByRole("button", { name: /Import all/ })).toBeNull();
  });
});
