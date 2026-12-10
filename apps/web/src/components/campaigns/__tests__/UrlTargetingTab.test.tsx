// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { stubRadixDom } from "./jsdom-setup";

const api = vi.hoisted(() => ({ searchUrl: vi.fn(), importLeads: vi.fn(), autoImportUrl: vi.fn() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("sonner", () => ({ toast }));

import UrlTargetingTab from "../UrlTargetingTab";

const ACCOUNT = { id: "acc-1", name: "Ada Account" };
const U1 = "https://www.linkedin.com/search/results/people/?keywords=cto";
const U2 = "https://www.linkedin.com/search/results/people/?keywords=cfo";
const U3 = "https://www.linkedin.com/search/results/people/?keywords=coo";

function renderTab(props: Partial<React.ComponentProps<typeof UrlTargetingTab>> = {}) {
  const onLeadsImported = vi.fn();
  const utils = render(
    <MemoryRouter>
      <UrlTargetingTab isLeadSheet leadSheetId="sheet-1" account={ACCOUNT} accounts={[ACCOUNT]} onLeadsImported={onLeadsImported} {...props} />
    </MemoryRouter>,
  );
  return { ...utils, onLeadsImported };
}
const urlInput = () => screen.getByPlaceholderText(/https:\/\/www\.linkedin\.com\/search\/results\/people/);
/** The remove button that sits with an added address (found by position, so it works whatever its label is). */
function removeButtonFor(url: string): HTMLElement {
  let el: HTMLElement | null = screen.getByText(url);
  while (el && !el.querySelector("button")) el = el.parentElement;
  return el!.querySelector("button")!;
}
async function addUrl(u: string) {
  fireEvent.change(urlInput(), { target: { value: u } });
  await userEvent.click(screen.getByRole("button", { name: /^Add$/ }));
}

beforeAll(stubRadixDom);
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  [toast, toast.success, toast.error, toast.info, toast.warning].forEach((f) => f.mockReset());
  api.searchUrl.mockResolvedValue({ data: { items: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }, error: null });
  api.importLeads.mockResolvedValue({ data: { imported: 2 }, error: null });
  api.autoImportUrl.mockResolvedValue({ data: {}, error: null });
});
afterEach(cleanup);

describe("UrlTargetingTab adding URLs", () => {
  it("refuses an address that is not LinkedIn", async () => {
    renderTab();
    await addUrl("https://example.com/x");
    expect(toast.error).toHaveBeenCalledWith("Enter a LinkedIn URL", { description: "Paste the address of a LinkedIn people-search results page." });
    expect(screen.queryByText(/search URL.* added/)).toBeNull();
  });

  it("refuses a profile link", async () => {
    renderTab();
    await addUrl("https://www.linkedin.com/in/someone");
    expect(toast.error).toHaveBeenCalledWith("That's a profile link, not a search", { description: "Run your search on LinkedIn (People) and paste the address of the results page." });
  });

  it("refuses a duplicate with an info toast", async () => {
    renderTab();
    await addUrl(U1);
    await addUrl(U1);
    expect(toast.info).toHaveBeenCalledWith("That URL is already in the list");
    expect(screen.getByText("1 search URL added")).toBeTruthy();
  });

  it("adds with Enter, clears the box, and removes with the remove button", async () => {
    renderTab();
    fireEvent.change(urlInput(), { target: { value: U1 } });
    fireEvent.keyDown(urlInput(), { key: "Enter" });
    expect(screen.getByText("1 search URL added")).toBeTruthy();
    expect((urlInput() as HTMLInputElement).value).toBe("");
    await userEvent.click(removeButtonFor(U1));
    expect(screen.queryByText(/search URL.* added/)).toBeNull();
  });

  it("ignores an empty box without a toast", async () => {
    renderTab();
    await userEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps import buttons off until an account and a URL exist", async () => {
    const { rerender } = renderTab({ account: null });
    await addUrl(U1);
    expect((screen.getByRole("button", { name: /Auto Import/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Import results/ }) as HTMLButtonElement).disabled).toBe(true);
    rerender(
      <MemoryRouter>
        <UrlTargetingTab isLeadSheet leadSheetId="sheet-1" account={ACCOUNT} accounts={[ACCOUNT]} />
      </MemoryRouter>,
    );
  });
});

describe("UrlTargetingTab import", () => {
  it("runs one search per URL, de-duplicates people, imports them and clears the list", async () => {
    api.searchUrl.mockResolvedValueOnce({ data: { items: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }, error: null });
    api.searchUrl.mockResolvedValueOnce({ data: { items: [{ id: "b", name: "B" }, { profile_id: "c", name: "C" }] }, error: null });
    const { onLeadsImported } = renderTab();
    await addUrl(U1);
    await addUrl(U2);
    await userEvent.click(screen.getByRole("button", { name: /Import results \(2 URLs\)/ }));
    await waitFor(() => expect(api.importLeads).toHaveBeenCalledTimes(1));
    expect(api.searchUrl).toHaveBeenCalledTimes(2);
    expect(api.searchUrl).toHaveBeenNthCalledWith(1, { account_id: "acc-1", url: U1, workspace_id: "ws-1" });
    expect(api.searchUrl).toHaveBeenNthCalledWith(2, { account_id: "acc-1", url: U2, workspace_id: "ws-1" });
    expect(api.importLeads).toHaveBeenCalledWith({ profiles: [{ id: "a", name: "A" }, { id: "b", name: "B" }, { profile_id: "c", name: "C" }], lead_sheet_id: "sheet-1" });
    expect(toast.success).toHaveBeenCalledWith("2 profiles imported");
    expect(onLeadsImported).toHaveBeenCalledWith(2);
    await waitFor(() => expect(screen.queryByText(/search URL.* added/)).toBeNull());
  });

  it("says nothing was found and does not import", async () => {
    api.searchUrl.mockResolvedValue({ data: { items: [] }, error: null });
    renderTab();
    await addUrl(U1);
    await userEvent.click(screen.getByRole("button", { name: /Import results/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("No profiles found", { description: undefined }));
    expect(api.importLeads).not.toHaveBeenCalled();
  });

  it("warns when some URLs fail but still imports the rest", async () => {
    api.searchUrl.mockResolvedValueOnce({ data: null, error: { message: "bad url" } });
    api.searchUrl.mockResolvedValueOnce({ data: { items: [{ id: "a", name: "A" }] }, error: null });
    renderTab();
    await addUrl(U1);
    await addUrl(U2);
    await userEvent.click(screen.getByRole("button", { name: /Import results/ }));
    await waitFor(() => expect(api.importLeads).toHaveBeenCalled());
    expect(toast.warning).toHaveBeenCalledWith("1 of 2 URLs could not be searched", { description: "bad url" });
  });

  it("reports a failed save and keeps the URLs", async () => {
    api.importLeads.mockResolvedValue({ data: null, error: { message: "db down" } });
    renderTab();
    await addUrl(U1);
    await userEvent.click(screen.getByRole("button", { name: /Import results/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Save failed", { description: "db down" }));
    expect(screen.getByText("1 search URL added")).toBeTruthy();
  });
});

describe("UrlTargetingTab auto import", () => {
  it("splits the count between URLs, rounding up", async () => {
    const { onLeadsImported } = renderTab();
    await addUrl(U1);
    await addUrl(U2);
    await addUrl(U3);
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(api.autoImportUrl).toHaveBeenCalledTimes(3));
    expect(api.autoImportUrl).toHaveBeenCalledWith({ target_count: 34, search_params: { account_id: "acc-1", url: U1 }, lead_sheet_id: "sheet-1" });
    expect(toast.success).toHaveBeenCalledWith("Auto-import started", { description: "Importing up to 34 leads from each of 3 searches" });
    expect(onLeadsImported).toHaveBeenCalledWith(0);
  });

  it("caps the count at 800 and floors it at 1", async () => {
    renderTab();
    await addUrl(U1);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "5000" } });
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(api.autoImportUrl).toHaveBeenCalled());
    expect(api.autoImportUrl.mock.calls[0][0].target_count).toBe(800);
    expect(toast.success).toHaveBeenCalledWith("Auto-import started", { description: "Importing up to 800 leads" });
    api.autoImportUrl.mockClear();
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "" } });
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(api.autoImportUrl).toHaveBeenCalled());
    expect(api.autoImportUrl.mock.calls[0][0].target_count).toBe(1);
  });

  it("lets the count box be cleared while typing", () => {
    renderTab();
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "" } });
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("");
  });

  it("reports when every URL fails", async () => {
    api.autoImportUrl.mockResolvedValue({ data: null, error: { message: "nope" } });
    renderTab();
    await addUrl(U1);
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Auto-import failed", { description: "nope" }));
  });
});
