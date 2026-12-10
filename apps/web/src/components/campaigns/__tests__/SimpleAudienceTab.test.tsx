// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installBrowserStubs } from "./jsdom-stubs";

const api = vi.hoisted(() => ({ bulkDelete: vi.fn() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: api }));
vi.mock("sonner", () => ({ toast }));

import SimpleAudienceTab from "../SimpleAudienceTab";

beforeAll(installBrowserStubs);
beforeEach(() => {
  api.bulkDelete.mockReset();
  api.bulkDelete.mockResolvedValue({ data: {}, error: null });
  Object.values(toast).forEach((f) => typeof f === "function" && (f as any).mockClear?.());
});
afterEach(cleanup);

const LEADS = [
  { id: "1", name: "Ada Lovelace", headline: "Mathematician", status: "pending", email: "ada@x.com", company: "Analytical Engines" },
  { id: "2", name: "Grace Hopper", headline: "Admiral", status: "replied", profile_url: "https://linkedin.com/in/grace" },
  { id: "3", name: "Alan Turing", title: "Cryptanalyst", status: "weird_status" },
];

function setup(props: Record<string, unknown> = {}) {
  const onLeadsDeleted = vi.fn();
  render(<SimpleAudienceTab leads={LEADS} campaign={{ id: "sheet-1", lead_count: 3 }} onLeadsDeleted={onLeadsDeleted} {...(props as any)} />);
  return { onLeadsDeleted };
}

describe("SimpleAudienceTab", () => {
  it("says when the lead sheet is not loaded", () => {
    render(<SimpleAudienceTab leads={[]} />);
    expect(screen.getByText("Lead sheet not loaded.")).toBeTruthy();
  });
  it("lists leads with a friendly status, and passes unknown statuses through", () => {
    setup();
    expect(screen.getByText("Audience (3)")).toBeTruthy();
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getByText("Replied")).toBeTruthy();
    expect(screen.getByText("weird_status")).toBeTruthy();
    expect(screen.getByText("Cryptanalyst")).toBeTruthy();
  });
  it("searches name, headline, profile url, email and company, and says how many were filtered", async () => {
    setup();
    const box = screen.getByPlaceholderText(/Search leads by name/);
    await userEvent.type(box, "analytical");
    expect(screen.getByText(/Audience \(1\)/).textContent).toContain("(filtered from 3)");
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    expect(screen.queryByText("Grace Hopper")).toBeNull();
    await userEvent.clear(box);
    await userEvent.type(box, "linkedin.com/in/grace");
    expect(screen.getByText("Grace Hopper")).toBeTruthy();
    await userEvent.clear(box);
    await userEvent.type(box, "zzz");
    expect(screen.getByText("No leads match your search")).toBeTruthy();
    expect(screen.getByText("Try adjusting your search terms")).toBeTruthy();
  });
  it("says there are no leads yet", () => {
    setup({ leads: [] });
    expect(screen.getByText("No leads imported yet")).toBeTruthy();
  });
  it("shows nothing but a loader while loading", () => {
    setup({ isLoading: true });
    expect(screen.queryByText("Ada Lovelace")).toBeNull();
  });
  it("deletes only the ticked leads after a confirm, with the sheet id", async () => {
    const { onLeadsDeleted } = setup();
    await userEvent.click(screen.getAllByRole("checkbox")[1]);
    await userEvent.click(screen.getByRole("button", { name: /Actions/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Delete Selected \(1\)/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Are you sure you want to delete 1 lead?");
    expect(api.bulkDelete).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.bulkDelete).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", lead_ids: expect.arrayContaining(["1"]) }));
    expect(api.bulkDelete.mock.calls[0][0].lead_ids).toHaveLength(1);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 leads deleted"));
    expect(onLeadsDeleted).toHaveBeenCalledOnce();
  });
  it("Select All from the Actions menu selects every lead", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: /Actions/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Select All 3/ }));
    await userEvent.click(screen.getByRole("button", { name: /Actions/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Delete Selected \(3\)/ }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.bulkDelete).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", lead_ids: ["1", "2", "3"] }));
  });
  it("shows an error and keeps the leads when the delete fails", async () => {
    api.bulkDelete.mockResolvedValue({ data: null, error: { message: "nope" } });
    const { onLeadsDeleted } = setup();
    await userEvent.click(screen.getAllByRole("checkbox")[1]);
    await userEvent.click(screen.getByRole("button", { name: /Actions/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Delete Selected/ }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Delete failed", { description: "nope" }));
    expect(onLeadsDeleted).not.toHaveBeenCalled();
  });
});
