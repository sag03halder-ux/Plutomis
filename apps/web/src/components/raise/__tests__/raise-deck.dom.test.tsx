// @vitest-environment jsdom
/**
 * The pitch deck on the Raise profile and in the investor drawer: the empty state and the upload (a wrong file is refused before it is sent), the deck row,
 * replace and delete (confirmed), preview and download, the share links (create body, status, views, copy, revoke), viewers, and the two drafts: they carry the
 * investor's own link, are editable text, and nothing is sent. Also the public page an investor opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ApiError } from "@/lib/api/http";

const api = vi.hoisted(() => ({ getDeck: vi.fn(), uploadDeck: vi.fn(), deleteDeck: vi.fn(), fetchDeckBlob: vi.fn(), createDeckLink: vi.fn(), revokeDeckLink: vi.fn(), getTargetDeckLink: vi.fn(), getPublicDeck: vi.fn() }));
vi.mock("@/lib/api/funding-raise-deck-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/funding-raise-deck-api")>()), ...api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toast) }));

import { DeckCard } from "@/components/raise/DeckCard";
import { DeckShare } from "@/components/raise/DeckShare";
import PublicDeckPage from "@/pages/PublicDeck";
import { PublicDeckError } from "@/lib/api/funding-raise-deck-api";
import type { Deck, DeckAnswer, DeckLink } from "@/lib/api/funding-raise-deck-api";
import { hasDash } from "@/lib/raise-deck";

const TOKEN = "T".repeat(43);
const deck: Deck = { name: "Acme Series A.pdf", kind: "pdf", mime: "application/pdf", size_bytes: 2.5 * 1024 * 1024, uploaded_at: "2026-11-02T08:00:00.000Z", uploaded_by: "u-1" };
const link = (over: Partial<DeckLink> = {}): DeckLink => ({ id: "l-1", token: TOKEN, path: `/deck/${TOKEN}`, label: "Seed list", target_id: null, status: "active", created_at: "2026-11-02T08:00:00.000Z", expires_at: null, revoked_at: null, view_count: 3, last_viewed_at: "2026-11-04T08:00:00.000Z", ...over });
const limits = { max_upload_mb: 50, kinds: ["pdf", "pptx"] as ("pdf" | "pptx")[] };
const answer = (over: Partial<DeckAnswer> = {}): DeckAnswer => ({ deck, links: [link()], limits, ...over });
const pdfFile = (name = "New deck.pdf", type = "application/pdf") => new File([new Uint8Array([37, 80, 68, 70, 45])], name, { type });

function mount(ui: React.ReactElement, url = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[url]}>{ui}</MemoryRouter></QueryClientProvider>);
}
let writeText: ReturnType<typeof vi.fn>;
/** userEvent.setup() installs its own clipboard, so the copy spy is attached after it. */
const setup = () => {
  const user = userEvent.setup();
  writeText = vi.spyOn(navigator.clipboard, "writeText") as unknown as ReturnType<typeof vi.fn>;
  return user;
};
beforeEach(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  for (const m of Object.values(api)) m.mockReset();
  api.getDeck.mockResolvedValue(answer());
  toast.success.mockReset(); toast.error.mockReset();
});
afterEach(cleanup);

describe("DeckCard", () => {
  it("no deck yet: says so and offers the upload, with the limit and the file types", async () => {
    api.getDeck.mockResolvedValue(answer({ deck: null, links: [] }));
    mount(<DeckCard canWrite />);
    expect(await screen.findByTestId("deck-empty")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Upload deck/ })).toBeTruthy();
    expect(screen.getByText(/PDF or PowerPoint \(\.pptx\), up to 50 MB/)).toBeTruthy();
    expect(screen.queryByLabelText("Share links")).toBeNull();
  });
  it("uploads a pdf: the file goes to the API and the deck row appears", async () => {
    api.getDeck.mockResolvedValue(answer({ deck: null, links: [] }));
    api.uploadDeck.mockImplementation(async (_f: File, o: any) => { o.onProgress?.(0.5); return answer(); });
    mount(<DeckCard canWrite />);
    await screen.findByTestId("deck-empty");
    const file = pdfFile();
    await userEvent.setup().upload(screen.getByTestId("deck-input"), file);
    await waitFor(() => expect(api.uploadDeck).toHaveBeenCalledTimes(1));
    expect(api.uploadDeck.mock.calls[0][0]).toBe(file);
    expect(await screen.findByText("Acme Series A.pdf")).toBeTruthy();
    expect(screen.getByText(/PDF, 2\.5 MB, uploaded 2 Nov 2026/)).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Deck uploaded", expect.anything());
  });
  it("refuses a wrong file before sending anything, and says why", async () => {
    api.getDeck.mockResolvedValue(answer({ deck: null, links: [] }));
    mount(<DeckCard canWrite />);
    await screen.findByTestId("deck-empty");
    // userEvent.upload honours the accept attribute, so the change is fired directly: a person can still pick any file
    fireEvent.change(screen.getByTestId("deck-input"), { target: { files: [new File(["x"], "notes.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })] } });
    expect((await screen.findByRole("alert")).textContent).toBe("Upload your deck as a PDF or a PowerPoint (.pptx) file.");
    expect(api.uploadDeck).not.toHaveBeenCalled();
  });
  it("shows the server's refusal as a message and keeps the old deck", async () => {
    api.uploadDeck.mockRejectedValue(new ApiError("The file content is not a PDF file", 415, "content_mismatch"));
    mount(<DeckCard canWrite />);
    await screen.findByTestId("deck-current");
    await userEvent.setup().upload(screen.getByTestId("deck-input"), pdfFile());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not upload the deck", { description: "The file content is not a PDF file" }));
    expect(screen.getByText("Acme Series A.pdf")).toBeTruthy();
  });
  it("the deck row: name, kind, size, upload date and views, ONE main action, and download, replace and delete grouped in a menu", async () => {
    mount(<DeckCard canWrite />);
    const row = await screen.findByTestId("deck-current");
    expect(within(row).getByText("Acme Series A.pdf")).toBeTruthy();
    expect(within(row).getByTestId("deck-views").textContent).toBe("3 views across your links, last 4 Nov 2026");
    // one visible button for the deck itself (Preview for a PDF); the rest are in "More deck actions"
    expect(within(row).getByRole("button", { name: /Preview/ })).toBeTruthy();
    for (const n of ["Download", "Replace", "Delete"]) expect(within(row).queryByRole("button", { name: new RegExp(n) })).toBeNull();
    const user = userEvent.setup();
    await user.click(within(row).getByRole("button", { name: "More deck actions" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent?.trim())).toEqual(["Download", "Replace", "Delete"]);
    await user.keyboard("{Escape}");
    api.uploadDeck.mockResolvedValue(answer({ deck: { ...deck, name: "v2.pdf" } }));
    await userEvent.setup().upload(screen.getByTestId("deck-input"), pdfFile("v2.pdf"));
    await waitFor(() => expect(api.uploadDeck).toHaveBeenCalled());
  });
  it("a pptx has no Preview, only Download", async () => {
    api.getDeck.mockResolvedValue(answer({ deck: { ...deck, name: "Deck.pptx", kind: "pptx" } }));
    mount(<DeckCard canWrite />);
    const row = await screen.findByTestId("deck-current");
    expect(within(row).queryByRole("button", { name: /Preview/ })).toBeNull();
    expect(within(row).getByRole("button", { name: /Download/ })).toBeTruthy();
    expect(within(row).getByText(/PowerPoint, 2\.5 MB/)).toBeTruthy();
  });
  it("delete asks first, then deletes and says how many links were switched off", async () => {
    api.deleteDeck.mockResolvedValue({ deleted: true, links_revoked: 2 });
    mount(<DeckCard canWrite />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "More deck actions" }));
    await userEvent.setup().click(await screen.findByRole("menuitem", { name: /Delete/ }));
    expect(api.deleteDeck).not.toHaveBeenCalled();
    const dlg = await screen.findByRole("alertdialog");
    expect(dlg.textContent).toContain("every share link stops working");
    await userEvent.setup().click(within(dlg).getByRole("button", { name: "Delete deck" }));
    await waitFor(() => expect(api.deleteDeck).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Deck deleted", { description: "2 share links were switched off." }));
  });
  it("preview opens a tab and points it at the private file; a failure closes the tab and says so", async () => {
    const tab = { location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as any);
    (URL as any).createObjectURL = vi.fn(() => "blob:preview");
    api.fetchDeckBlob.mockResolvedValueOnce(new Blob(["%PDF-"]));
    mount(<DeckCard canWrite />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Preview/ }));
    await waitFor(() => expect(tab.location.href).toBe("blob:preview"));
    expect(api.fetchDeckBlob).toHaveBeenCalledWith("inline");
    api.fetchDeckBlob.mockRejectedValueOnce(new ApiError("Deck not found", 404));
    await user.click(screen.getByRole("button", { name: /Preview/ }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith("Could not open the deck", { description: "Deck not found" });
    open.mockRestore();
  });
  it("lists the share links with status, views, last viewed and expiry; only an active link can be copied or revoked", async () => {
    api.getDeck.mockResolvedValue(answer({ links: [
      link(),
      link({ id: "l-2", label: "Old", status: "revoked", revoked_at: "2026-11-03T08:00:00.000Z", view_count: 1 }),
      link({ id: "l-3", label: null, status: "expired", expires_at: "2026-10-01T08:00:00.000Z", view_count: 0, last_viewed_at: null }),
    ] }));
    mount(<DeckCard canWrite />);
    const rows = await screen.findAllByTestId("deck-link");
    expect(rows.map((r) => r.getAttribute("data-status"))).toEqual(["active", "revoked", "expired"]);
    expect(within(rows[0]!).getByText(/3 views, last viewed 4 Nov 2026\. No expiry\./)).toBeTruthy();
    expect(within(rows[1]!).getByText(/1 view, last viewed 4 Nov 2026\. Switched off 3 Nov 2026\./)).toBeTruthy();
    expect(within(rows[2]!).getByText("Share link")).toBeTruthy();
    expect(within(rows[2]!).getByText(/0 views, not viewed yet\. Expired 1 Oct 2026\./)).toBeTruthy();
    expect(within(rows[0]!).getByRole("button", { name: /Copy link/ })).toBeTruthy();
    expect(within(rows[1]!).queryByRole("button")).toBeNull();
    expect(within(rows[2]!).queryByRole("button")).toBeNull();
  });
  it("copy link copies this app's address of the link", async () => {
    mount(<DeckCard canWrite />);
    await setup().click(await screen.findByRole("button", { name: /Copy link/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/deck/${TOKEN}`));
  });
  it("creates a link with the name and the expiry the person chose", async () => {
    api.createDeckLink.mockResolvedValue(link({ id: "l-9" }));
    mount(<DeckCard canWrite />);
    const user = setup();
    // the form opens on demand, so the card stays short
    expect(screen.queryByLabelText("Name (optional)")).toBeNull();
    await user.click(await screen.findByRole("button", { name: /New link/ }));
    await user.type(await screen.findByLabelText("Name (optional)"), "  Angels ");
    await user.click(screen.getByRole("combobox", { name: "Expires" }));
    await user.click(await screen.findByRole("option", { name: "30 days" }));
    await user.click(screen.getByRole("button", { name: /Create link/ }));
    await waitFor(() => expect(api.createDeckLink).toHaveBeenCalledWith({ label: "Angels", expires_in_days: 30 }));
    await waitFor(() => expect(screen.queryByTestId("new-link-form")).toBeNull());
  });
  it("revoke asks first and then switches the link off", async () => {
    api.revokeDeckLink.mockResolvedValue(link({ status: "revoked" }));
    mount(<DeckCard canWrite />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(api.revokeDeckLink).not.toHaveBeenCalled();
    const dlg = await screen.findByRole("alertdialog");
    await user.click(within(dlg).getByRole("button", { name: "Revoke link" }));
    await waitFor(() => expect(api.revokeDeckLink).toHaveBeenCalledWith("l-1"));
  });
  it("a viewer can see and download but has no upload, replace, delete, create or revoke", async () => {
    mount(<DeckCard canWrite={false} />);
    await screen.findByTestId("deck-current");
    for (const n of [/Replace/, /Delete/, /Create link/, /New link/, /^Revoke$/]) expect(screen.queryByRole("button", { name: n })).toBeNull();
    expect(screen.getByRole("button", { name: /Preview/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Copy link/ })).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "More deck actions" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent?.trim())).toEqual(["Download"]);
    cleanup();
    // a PowerPoint for a viewer: Download is the main action and there is no menu at all
    api.getDeck.mockResolvedValue(answer({ deck: { ...deck, name: "Deck.pptx", kind: "pptx" } }));
    mount(<DeckCard canWrite={false} />);
    await screen.findByTestId("deck-current");
    expect(screen.getByRole("button", { name: /Download/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More deck actions" })).toBeNull();
  });
  it("takes a deck dropped on the card", async () => {
    api.getDeck.mockResolvedValue(answer({ deck: null, links: [] }));
    api.uploadDeck.mockResolvedValue(answer());
    mount(<DeckCard canWrite />);
    const zone = await screen.findByTestId("deck-empty");
    fireEvent.drop(zone, { dataTransfer: { files: [pdfFile("Dropped.pdf")] } });
    await waitFor(() => expect(api.uploadDeck).toHaveBeenCalled());
    expect((api.uploadDeck.mock.calls[0][0] as File).name).toBe("Dropped.pdf");
  });
  it("a viewer with no deck is told who can upload", async () => {
    api.getDeck.mockResolvedValue(answer({ deck: null, links: [] }));
    mount(<DeckCard canWrite={false} />);
    expect((await screen.findByTestId("deck-empty")).textContent).toContain("An owner or member can upload the deck.");
    expect(screen.queryByRole("button", { name: /Upload deck/ })).toBeNull();
  });
  it("a failed load says so with Retry; the suite being off shows nothing here", async () => {
    api.getDeck.mockRejectedValue(new ApiError("boom", 500));
    mount(<DeckCard canWrite />);
    expect(await screen.findByText("Could not load your pitch deck")).toBeTruthy();
    api.getDeck.mockResolvedValue(answer());
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("deck-current")).toBeTruthy();
    cleanup();
    api.getDeck.mockReset().mockRejectedValue(new ApiError("Not found", 404));
    const { container } = mount(<DeckCard canWrite />);
    await waitFor(() => expect(api.getDeck).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toBe(""));
  });
  it("none of the words on the card use an em or en dash", async () => {
    const { container } = mount(<DeckCard canWrite />);
    await screen.findByTestId("deck-current");
    expect(hasDash(container.textContent ?? "")).toBe(false);
  });
});

describe("DeckShare (investor drawer)", () => {
  const made = (over: Partial<DeckLink> = {}) => ({ link: link({ id: "l-t", target_id: "t-1", label: "Acme Ventures", expires_at: "2026-12-02T08:00:00.000Z", view_count: 0, ...over }), created: true });
  it("no deck: points to the Raise profile and offers no draft", async () => {
    api.getDeck.mockResolvedValue(answer({ deck: null, links: [] }));
    mount(<DeckShare targetId="t-1" canWrite />);
    const box = await screen.findByTestId("deck-share-none");
    expect(within(box).getByRole("link", { name: "Raise profile" }).getAttribute("href")).toBe("/raise/profile");
    expect(screen.queryByRole("button", { name: /deck/i })).toBeNull();
  });
  it("Attach deck (email draft): asks for this investor's link and writes an editable email that carries it; nothing is sent", async () => {
    api.getTargetDeckLink.mockResolvedValue(made());
    mount(<DeckShare targetId="t-1" canWrite />);
    await userEvent.setup().click(await screen.findByRole("button", { name: /Attach deck \(email draft\)/ }));
    const draft = await screen.findByTestId("deck-draft");
    expect(api.getTargetDeckLink).toHaveBeenCalledWith("t-1");
    expect(draft.getAttribute("data-channel")).toBe("email");
    const url = `${window.location.origin}/deck/${TOKEN}`;
    expect((screen.getByLabelText("Email draft") as HTMLTextAreaElement).value).toContain(url);
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("Our pitch deck");
    expect(screen.getByTestId("deck-draft-link-info").textContent).toContain("works until 2 Dec 2026");
    // the box is editable text
    const box = screen.getByLabelText("Email draft") as HTMLTextAreaElement;
    await userEvent.setup().type(box, " P.S.");
    expect(box.value.endsWith("P.S.")).toBe(true);
    // the only calls are the link and the deck: there is no send call to make
    expect(Object.keys(api).filter((k) => /send/i.test(k))).toEqual([]);
  });
  it("Add deck link (LinkedIn draft): a short message with the link and no subject", async () => {
    api.getTargetDeckLink.mockResolvedValue(made());
    mount(<DeckShare targetId="t-1" canWrite />);
    await userEvent.setup().click(await screen.findByRole("button", { name: /Add deck link \(LinkedIn draft\)/ }));
    const draft = await screen.findByTestId("deck-draft");
    expect(draft.getAttribute("data-channel")).toBe("linkedin");
    expect(screen.queryByLabelText("Subject")).toBeNull();
    expect((screen.getByLabelText("LinkedIn message draft") as HTMLTextAreaElement).value).toContain(`/deck/${TOKEN}`);
  });
  it("the draft can be copied", async () => {
    api.getTargetDeckLink.mockResolvedValue(made());
    mount(<DeckShare targetId="t-1" canWrite />);
    const user = setup();
    await user.click(await screen.findByRole("button", { name: /Attach deck/ }));
    const draft = await screen.findByTestId("deck-draft");
    await user.click(within(draft).getAllByRole("button", { name: /Copy/ })[1]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining(`/deck/${TOKEN}`)));
  });
  it("tells the truth about email attachments and says nothing is sent", async () => {
    mount(<DeckShare targetId="t-1" canWrite />);
    const sec = await screen.findByTestId("deck-share");
    expect(sec.textContent).toContain("Email cannot carry attachments yet");
    expect(sec.textContent).toContain("Nothing is sent");
    expect(hasDash(sec.textContent ?? "")).toBe(false);
  });
  it("a failed link shows an error and no draft", async () => {
    api.getTargetDeckLink.mockRejectedValue(new ApiError("Target not found", 404));
    mount(<DeckShare targetId="t-1" canWrite />);
    await userEvent.setup().click(await screen.findByRole("button", { name: /Attach deck/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not make the draft", { description: "Target not found" }));
    expect(screen.queryByTestId("deck-draft")).toBeNull();
  });
  it("a viewer cannot make a draft", async () => {
    mount(<DeckShare targetId="t-1" canWrite={false} />);
    await screen.findByTestId("deck-share");
    expect(screen.queryByRole("button", { name: /Attach deck/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add deck link/ })).toBeNull();
  });
});

describe("the public deck page", () => {
  const page = () => mount(<Routes><Route path="/deck/:token" element={<PublicDeckPage />} /></Routes>, `/deck/${TOKEN}`);
  it("a pdf: names the file and offers Open and Download straight to the public file address", async () => {
    api.getPublicDeck.mockResolvedValue({ name: "Acme.pdf", kind: "pdf", size_bytes: 1048576, previewable: true });
    page();
    expect(await screen.findByRole("heading", { name: "Acme.pdf" })).toBeTruthy();
    const open = screen.getByRole("link", { name: /Open the deck/ });
    expect(open.getAttribute("href")).toMatch(new RegExp(`/api/v1/public/raise-deck/${TOKEN}/file$`));
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toContain("noopener");
    expect(screen.getByRole("link", { name: /Download/ }).getAttribute("href")).toMatch(/\/file\?download=1$/);
    expect(api.getPublicDeck).toHaveBeenCalledWith(TOKEN, expect.anything());
    expect(document.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex,nofollow");
  });
  it("a pptx: Download only", async () => {
    api.getPublicDeck.mockResolvedValue({ name: "Acme.pptx", kind: "pptx", size_bytes: 1048576, previewable: false });
    page();
    await screen.findByRole("heading", { name: "Acme.pptx" });
    expect(screen.queryByRole("link", { name: /Open the deck/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Download/ })).toBeTruthy();
  });
  it("an unknown, expired or switched off link is one calm message", async () => {
    api.getPublicDeck.mockRejectedValue(new PublicDeckError("x", 404));
    page();
    expect(await screen.findByRole("heading", { name: "This link is not valid" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("a connection problem is not shown as an invalid link and can be retried", async () => {
    api.getPublicDeck.mockRejectedValueOnce(new PublicDeckError("Network error", 0));
    page();
    expect(await screen.findByRole("heading", { name: "Could not load the deck" })).toBeTruthy();
    api.getPublicDeck.mockResolvedValue({ name: "Acme.pdf", kind: "pdf", size_bytes: 10, previewable: true });
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Acme.pdf" })).toBeTruthy();
  });
});
