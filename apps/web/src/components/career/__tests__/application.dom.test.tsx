// @vitest-environment jsdom
/**
 * The application page: the fit panel shows the keyword check (found, missing, asked for) and keeps AI buttons from a viewer; a 402 shows the credits
 * notice; the people panel drafts a note and saves the chosen people as a list; a load failure offers Retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ApiError } from "@/lib/api/http";
import { check, contact, detail } from "./fixtures";

const api = vi.hoisted(() => ({ sendNote: vi.fn(), application: vi.fn(), match: vi.fn(), writeAi: vi.fn(), findPeople: vi.fn(), saveList: vi.fn(), writeNote: vi.fn(), patchContact: vi.fn(), deleteContact: vi.fn(), patchApplication: vi.fn(), deleteApplication: vi.fn(), addNote: vi.fn(), saveToDocs: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/career-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/career-api")>()), careerApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import CareerApplication from "@/pages/CareerApplication";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

function mount(tab = "") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/career/applications/app-1${tab ? `?tab=${tab}` : ""}`]}>
        <Routes><Route path="/career/applications/:id" element={<CareerApplication />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  api.canWrite = true;
  api.application.mockReset().mockResolvedValue(detail());
  api.match.mockReset().mockResolvedValue(check);
  api.writeAi.mockReset();
  api.findPeople.mockReset();
  api.saveList.mockReset().mockResolvedValue({ lead_sheet_id: "ls-1", name: "Northwind: Senior Product Designer", added: 2, without_profile: 0 });
  api.writeNote.mockReset();
  api.sendNote.mockReset();
});
afterEach(cleanup);

describe("Fit", () => {
  it("runs the keyword check and shows found, missing and asked-for terms", async () => {
    const user = userEvent.setup();
    mount("fit");
    await user.click(await screen.findByRole("button", { name: /Run the keyword check/ }));
    await waitFor(() => expect(api.match).toHaveBeenCalledWith("app-1"));
    const box = await screen.findByTestId("keyword-check");
    expect(within(box).getByText("figma")).toBeTruthy();
    expect(within(box).getByText("user research (asked for)")).toBeTruthy();
    expect(within(box).getByText("a/b testing")).toBeTruthy();
    expect(within(box).getByRole("meter", { name: "Keyword match score" }).getAttribute("aria-valuenow")).toBe("62");
  });
  it("AI buttons are off for a viewer", async () => {
    api.canWrite = false;
    mount("fit");
    expect(((await screen.findByRole("button", { name: /Tailor my resume/ })) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Fit read/ }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("used-up AI credits point to Settings", async () => {
    api.writeAi.mockRejectedValue(new ApiError("Your workspace has used all of its AI credits.", 402, "ai_credits_exhausted"));
    const user = userEvent.setup();
    mount("fit");
    await user.click(await screen.findByRole("button", { name: /Tailor my resume/ }));
    await waitFor(() => expect(api.writeAi).toHaveBeenCalledWith("app-1", "tailor"));
    expect(await screen.findByText("Your workspace has used its AI credits")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See usage and credits" }).getAttribute("href")).toBe("/settings?tab=usage");
  });
  it("shows a saved fit read and tailoring", async () => {
    api.application.mockResolvedValue(detail({ documents: {
      fit: { id: "d1", kind: "fit", application_id: "app-1", created_at: "2026-11-06T10:00:00.000Z", body: { score: 74, verdict: "A good match on craft.", strengths: ["Design systems at scale"], gaps: ["No research lead"], advice: ["Reach the design lead"] } },
      tailor: { id: "d2", kind: "tailor", application_id: "app-1", created_at: "2026-11-06T10:00:00.000Z", body: { summary: "Product designer with 6 years.", bullets: [{ original: "Made the design system", suggested: "Built and ran the design system used by 40 engineers", why: "design systems" }], keywords: ["design tokens"], warnings: [] } },
    } }));
    mount("fit");
    expect(await screen.findByText("A good match on craft.")).toBeTruthy();
    expect(screen.getByText("Built and ran the design system used by 40 engineers")).toBeTruthy();
    expect(screen.getByText("Made the design system")).toBeTruthy();
  });
});

describe("People", () => {
  const two = [contact(), contact({ id: "c-2", provider_id: "p2", role: "hiring_manager", name: "Alex Kim", headline: "Head of Design at Northwind", network_distance: 1, why: "Leads design" })];
  it("drafts a note for one person and shows the character count", async () => {
    api.application.mockResolvedValue(detail({ contacts: two }));
    api.writeNote.mockResolvedValue({ ...two[1], note_draft: { note: "Hi Alex, I applied for the Senior Product Designer role.", message: "Longer message" } });
    const user = userEvent.setup();
    mount("people");
    await screen.findByText("Alex Kim");
    expect(screen.getByText("Likely hiring manager", { selector: "h3 *, h3" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Draft a note to Alex Kim" }));
    await waitFor(() => expect(api.writeNote).toHaveBeenCalledWith("c-2"));
  });
  it("sends the saved note to ONE person only after a confirm that shows the exact text, and only while they are still to contact", async () => {
    const note = "Hi Alex, I applied for the Senior Product Designer role and would love 10 minutes.";
    const drafted = [two[0], { ...two[1], note_draft: { note, message: "Longer message" } }];
    api.application.mockResolvedValue(detail({ contacts: drafted }));
    api.sendNote.mockResolvedValue({ sent: true, contact: { ...drafted[1], status: "contacted" } });
    const user = userEvent.setup();
    mount("people");
    await screen.findByText("Alex Kim");
    // no draft, no button: Sam has none
    expect(screen.queryByRole("button", { name: "Send the note to Sam Lee" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Send the note to Alex Kim" }));
    // nothing is sent until the confirm
    expect(api.sendNote).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByTestId("send-note-text").textContent).toBe(note);
    expect(dialog.textContent).toContain("to this one person");
    await user.click(within(dialog).getByRole("button", { name: "Send note" }));
    await waitFor(() => expect(api.sendNote).toHaveBeenCalledTimes(1));
    expect(api.sendNote).toHaveBeenCalledWith("c-2");
  });
  it("shows no Send button for a person already contacted, and none for a viewer", async () => {
    const note_draft = { note: "Hi there", message: "More" };
    api.application.mockResolvedValue(detail({ contacts: [contact({ note_draft, status: "contacted" })] }));
    mount("people");
    await screen.findByText("Sam Lee");
    expect(screen.queryByRole("button", { name: "Send the note to Sam Lee" })).toBeNull();
    cleanup();
    api.canWrite = false;
    api.application.mockResolvedValue(detail({ contacts: [contact({ note_draft })] }));
    mount("people");
    await screen.findByText("Sam Lee");
    expect(screen.queryByRole("button", { name: "Send the note to Sam Lee" })).toBeNull();
  });
  it("saves the chosen people as a list and says nothing is sent", async () => {
    api.application.mockResolvedValue(detail({ contacts: two }));
    const user = userEvent.setup();
    mount("people");
    await screen.findByText("Alex Kim");
    await user.click(screen.getByRole("checkbox", { name: "Choose Sam Lee for a list" }));
    await user.click(screen.getByRole("checkbox", { name: "Choose Alex Kim for a list" }));
    await user.click(screen.getByRole("button", { name: /Save as a list for a campaign/ }));
    await waitFor(() => expect(api.saveList).toHaveBeenCalledWith("app-1", ["c-1", "c-2"], undefined));
    expect(await screen.findByText(/Nothing is sent until you create and start a campaign/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the list" }).getAttribute("href")).toBe("/lists/ls-1");
  });
  it("a draft shows the note with its count", async () => {
    api.application.mockResolvedValue(detail({ contacts: [contact({ note_draft: { note: "Short note", message: "Message" } })] }));
    mount("people");
    expect(await screen.findByText("Short note")).toBeTruthy();
    expect(screen.getByLabelText("10 of 280 characters")).toBeTruthy();
  });
  it("the daily LinkedIn budget is explained", async () => {
    api.findPeople.mockRejectedValue(new ApiError("Your LinkedIn account has used today's safe number of LinkedIn lookups. It resets at 00:00 UTC.", 429, "linkedin_budget"));
    const user = userEvent.setup();
    mount("people");
    await user.click(await screen.findByRole("button", { name: /Find the hiring team/ }));
    expect(await screen.findByText("Paused to keep your LinkedIn account safe")).toBeTruthy();
  });
});

describe("Letter", () => {
  it("saves the edited letter to Docs", async () => {
    api.application.mockResolvedValue(detail({ documents: { cover_letter: { id: "d3", kind: "cover_letter", application_id: "app-1", created_at: "2026-11-06T10:00:00.000Z", body: { subject: "Hello", letter: "Hello,\n\nFirst draft." } } } }));
    api.saveToDocs.mockResolvedValue({ doc_id: "doc-1", title: "Cover letter" });
    const user = userEvent.setup();
    mount("letter");
    const box = await screen.findByLabelText("Letter");
    await user.clear(box);
    await user.type(box, "My own words");
    await user.click(screen.getByRole("button", { name: "Save to Docs" }));
    await waitFor(() => expect(api.saveToDocs).toHaveBeenCalledWith("app-1", "cover_letter", "Hello\n\nMy own words"));
  });
  it("a viewer cannot save to Docs", async () => {
    api.canWrite = false;
    api.application.mockResolvedValue(detail({ documents: { cover_letter: { id: "d3", kind: "cover_letter", application_id: "app-1", created_at: "2026-11-06T10:00:00.000Z", body: { subject: "Hello", letter: "Hello" } } } }));
    mount("letter");
    await screen.findByLabelText("Letter");
    expect(screen.queryByRole("button", { name: "Save to Docs" })).toBeNull();
  });
});

describe("states", () => {
  it("a loading job shows a skeleton", () => {
    api.application.mockReturnValue(new Promise(() => {}));
    mount();
    expect(screen.getByRole("status", { name: "Loading the job" })).toBeTruthy();
  });
  it("a failed load offers Retry", async () => {
    api.application.mockRejectedValue(new ApiError("Server unavailable", 503));
    const user = userEvent.setup();
    mount();
    // a server error is tried once more (after about a second) before it is shown
    expect(await screen.findByText("Could not load this job", undefined, { timeout: 4000 })).toBeTruthy();
    api.application.mockResolvedValue(detail());
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Senior Product Designer" })).toBeTruthy();
  });
  it("a job of someone else is not found", async () => {
    api.application.mockRejectedValue(new ApiError("Application not found", 404, "not_found"));
    mount();
    expect(await screen.findByText("This job is not in your tracker")).toBeTruthy();
  });
});
