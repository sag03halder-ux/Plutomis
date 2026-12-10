// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({
  update: vi.fn(),
  listTemplates: vi.fn(),
  filterTemplates: vi.fn(),
  listEmailAccounts: vi.fn(),
  createFile: vi.fn(),
  alert: vi.fn(),
  upload: vi.fn(),
  listFiles: vi.fn(),
  attachConfig: vi.fn(),
}));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws1" }) }));
vi.mock("@/lib/api/files-api", () => ({ uploadFile: (...a: any[]) => api.upload(...a), filesApi: { list: (...a: any[]) => api.listFiles(...a) } }));
vi.mock("@/lib/api/message-attachments-api", () => ({ messageAttachmentsApi: { config: (...a: any[]) => api.attachConfig(...a) } }));
vi.mock("@/lib/api", () => ({
  campaignsApi: { update: api.update },
  accountsApi: { listEmailAccounts: api.listEmailAccounts },
  templatesApi: { list: api.listTemplates },
}));
vi.mock("@/api/entities", () => ({ MessageTemplate: { filter: api.filterTemplates }, Lead: { filter: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/api/appwriteClient", () => ({
  storage: { createFile: api.createFile, getFilePreview: () => ({ href: "" }) },
  BUCKETS: { chat_attachments: "chat_attachments" },
  ID: { unique: () => "uid-1" },
}));
vi.mock("../LexicalMessageEditor", async () => ({ default: (await import("./mock-editor")).MockEditor }));

import FollowUpMessagesModal, { type FollowUpMessage } from "../FollowUpMessagesModal";
import EmailFollowUpMessagesModal, { type EmailFollowUpMessage } from "../EmailFollowUpMessagesModal";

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
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }));
});
beforeEach(() => {
  api.filterTemplates.mockResolvedValue([{ id: "t1", name: "Warm intro", message: "Hi from template" }]);
  api.listTemplates.mockResolvedValue({ data: [{ id: "t1", name: "Warm intro", message: "Body from template", subject: "Subject from template" }], error: null });
  api.listEmailAccounts.mockResolvedValue({ data: [], error: null });
  api.update.mockResolvedValue({ data: {}, error: null });
  api.createFile.mockResolvedValue({ $id: "file-1" });
  api.attachConfig.mockResolvedValue({ limits: { max_files: 3, extensions: ["pdf", "pptx", "docx", "xlsx", "png", "jpg", "jpeg"], email_total_mb: 15, linkedin_total_mb: 15 }, pitch_deck: { available: false } });
  api.listFiles.mockResolvedValue({ files: [], total: 0 });
  api.upload.mockReset();
  vi.stubGlobal("alert", api.alert);
  window.alert = api.alert;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const msgs = (): FollowUpMessage[] => [
  { delay: 1, delay_hours: 0, message: "First message" },
  { delay: 3, delay_hours: 4, message: "Second message" },
  { delay: 7, message: "Third message" },
];

const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function LinkedInHarness({ initial = msgs(), onSave = vi.fn(), onOpenChange = vi.fn() }: { initial?: FollowUpMessage[]; onSave?: any; onOpenChange?: any }) {
  return (
    <QueryClientProvider client={qc()}>
      <MemoryRouter>
        <FollowUpMessagesModal open onOpenChange={onOpenChange} initialMessages={initial} onSave={onSave} account={{ account_name: "Priya Shah" }} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

/** The row of a message in the sequence rail: the nearest ancestor of its label that holds a button. */
function row(label: string | RegExp): HTMLElement {
  let el: HTMLElement | null = screen.getAllByText(label)[0];
  while (el && !el.querySelector("button")) el = el.parentElement;
  return el as HTMLElement;
}
const editorBox = () => screen.getByRole("textbox", { name: /editor body 2000/i }) as HTMLTextAreaElement;
const saveBtn = () => screen.getByRole("button", { name: /save (draft|follow-?ups)/i });
const addBtn = () => screen.getAllByRole("button", { name: /add (step|message|email)/i })[0];
const templateSelect = async () => {
  await waitFor(() => expect(screen.getAllByRole("combobox").some((c) => /select a template|load template/i.test(c.textContent ?? "") || /template/i.test(c.getAttribute("aria-label") ?? ""))).toBe(true));
  return screen.getAllByRole("combobox").find((c) => /select a template|load template/i.test(c.textContent ?? "") || /template/i.test(c.getAttribute("aria-label") ?? ""))!;
};
const removeInRow = (label: string | RegExp) => within(row(label)).getByRole("button", { name: /^remove /i });

describe("LinkedIn follow-up modal", () => {
  it("lists the messages with their delays and opens the first one", async () => {
    render(<LinkedInHarness />);
    expect(await screen.findByText("Initial Follow-up")).toBeTruthy();
    expect(screen.getByText("Message 2")).toBeTruthy();
    expect(screen.getByText("Message 3")).toBeTruthy();
    expect(editorBox().value).toBe("First message");
    const [days, hours] = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    expect(days.value).toBe("1");
    expect(hours.value).toBe("0");
  });

  it("selects another message and edits its delay, hours and text", async () => {
    const onSave = vi.fn();
    render(<LinkedInHarness onSave={onSave} />);
    fireEvent.click(await screen.findByText("Message 2"));
    await waitFor(() => expect(editorBox().value).toBe("Second message"));
    const [days, hours] = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    expect(days.value).toBe("3");
    expect(hours.value).toBe("4");
    fireEvent.change(days, { target: { value: "5" } });
    fireEvent.change(hours, { target: { value: "2" } });
    fireEvent.change(editorBox(), { target: { value: "Edited second" } });
    fireEvent.click(saveBtn());
    expect(onSave).toHaveBeenCalledWith([
      { delay: 1, delay_hours: 0, message: "First message" },
      { delay: 5, delay_hours: 2, message: "Edited second" },
      { delay: 7, message: "Third message" },
    ]);
  });

  it("adds a message with the default delay and selects it", async () => {
    const onSave = vi.fn();
    render(<LinkedInHarness onSave={onSave} />);
    await screen.findByText("Initial Follow-up");
    fireEvent.click(addBtn());
    expect(await screen.findByText("Message 4")).toBeTruthy();
    await waitFor(() => expect(editorBox().value).toBe(""));
    const [days, hours] = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    expect(days.value).toBe("1");
    expect(hours.value).toBe("0");
    fireEvent.click(saveBtn());
    expect(onSave.mock.calls[0][0]).toHaveLength(4);
    expect(onSave.mock.calls[0][0][3]).toEqual({ message: "", delay: 1, delay_hours: 0 });
  });

  it("removes a message and moves the selection to the previous one", async () => {
    const onSave = vi.fn();
    render(<LinkedInHarness onSave={onSave} />);
    fireEvent.click(await screen.findByText("Message 2"));
    await waitFor(() => expect(editorBox().value).toBe("Second message"));
    fireEvent.click(removeInRow("Message 2"));
    await waitFor(() => expect(editorBox().value).toBe("First message"));
    expect(screen.queryByText("Message 3")).toBeNull();
    fireEvent.click(saveBtn());
    expect(onSave).toHaveBeenCalledWith([
      { delay: 1, delay_hours: 0, message: "First message" },
      { delay: 7, message: "Third message" },
    ]);
  });

  it("keeps the selection on the same message when an earlier one is removed", async () => {
    render(<LinkedInHarness />);
    fireEvent.click(await screen.findByText("Message 3"));
    await waitFor(() => expect(editorBox().value).toBe("Third message"));
    fireEvent.click(removeInRow("Initial Follow-up"));
    await waitFor(() => expect(screen.queryByText("Message 3")).toBeNull());
    expect(editorBox().value).toBe("Third message");
  });

  it("shows an empty state with a way to add once everything is removed", async () => {
    render(<LinkedInHarness initial={[{ delay: 1, message: "Only" }]} />);
    await screen.findByText("Initial Follow-up");
    fireEvent.click(removeInRow("Initial Follow-up"));
    await waitFor(() => expect(screen.queryByText("Initial Follow-up")).toBeNull());
    expect(screen.queryByRole("textbox", { name: /editor body/i })).toBeNull();
    const adds = screen.getAllByRole("button", { name: /add (step|message|email)/i });
    expect(adds.length).toBeGreaterThan(0);
    fireEvent.click(adds[adds.length - 1]);
    await waitFor(() => expect(editorBox().value).toBe(""));
  });

  it("loads a template into the selected message", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<LinkedInHarness onSave={onSave} />);
    await screen.findByText("Initial Follow-up");
    const select = await templateSelect();
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    await user.click(select);
    await user.click(await screen.findByRole("option", { name: "Warm intro" }));
    fireEvent.click(saveBtn());
    expect(onSave.mock.calls[0][0][0].message).toBe("Hi from template");
  });

  it("Cancel closes without saving", async () => {
    const onSave = vi.fn();
    const onOpenChange = vi.fn();
    render(<LinkedInHarness onSave={onSave} onOpenChange={onOpenChange} />);
    await screen.findByText("Initial Follow-up");
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSave).not.toHaveBeenCalled();
  });

  describe("attachments (workspace Files, sent when the message goes out)", () => {
    const pick = (files: File[]) => {
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { value: files, configurable: true });
      fireEvent.change(input);
    };
    const stored = (name: string, mime: string, size: number, id = `f-${name}`) => ({ id, name, mime, size_bytes: size });
    const bodyText = () => document.body.textContent ?? "";

    it("uploads to the workspace Files and saves a reference (not the bytes) on the step, with the file's name and size", async () => {
      const onSave = vi.fn();
      api.upload.mockResolvedValue(stored("deck.pdf", "application/pdf", 2048, "file-1"));
      render(<LinkedInHarness onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      pick([new File(["x"], "deck.pdf", { type: "application/pdf" })]);
      await waitFor(() => expect(screen.getAllByRole("listitem").some((li) => /deck\.pdf/.test(li.textContent ?? ""))).toBe(true));
      expect(api.upload).toHaveBeenCalledTimes(1);
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[0][0][0].file_attachments).toEqual([{ kind: "file", file_id: "file-1", name: "deck.pdf", mime: "application/pdf", size_bytes: 2048 }]);
      expect(onSave.mock.calls[0][0][0].attachments).toBeUndefined(); // the old bucket list is not written by this editor
      expect(api.createFile).not.toHaveBeenCalled(); // the old no-op storage stub is gone
    });

    it("refuses a type outside PDF, PPTX, DOCX, XLSX, PNG and JPG before any upload, and says so", async () => {
      render(<LinkedInHarness />);
      await screen.findByText("Initial Follow-up");
      pick([new File(["x"], "macro.exe", { type: "application/x-msdownload" })]);
      await waitFor(() => expect(bodyText()).toMatch(/macro\.exe cannot be attached/));
      expect(bodyText()).toMatch(/PDF, PPTX, DOCX, XLSX, PNG, JPG/);
      expect(api.upload).not.toHaveBeenCalled();
    });

    it("shows the LinkedIn limit and refuses a file that takes the total past 15 MB", async () => {
      render(<LinkedInHarness />);
      await screen.findByText("Initial Follow-up");
      expect(bodyText()).toMatch(/Up to 3 files, PDF, PPTX, DOCX, XLSX, PNG, JPG\. 15 MB in total for a LinkedIn message\./);
      const big = new File([new Uint8Array(1)], "big.pdf", { type: "application/pdf" });
      Object.defineProperty(big, "size", { value: 16 * 1024 * 1024 });
      pick([big]);
      await waitFor(() => expect(bodyText()).toMatch(/can carry 15 MB in total/));
      expect(api.upload).not.toHaveBeenCalled();
    });

    it("tells the person when an upload fails and adds nothing", async () => {
      api.upload.mockRejectedValue(new Error("Storage is not configured"));
      render(<LinkedInHarness />);
      await screen.findByText("Initial Follow-up");
      pick([new File(["x"], "deck.pdf", { type: "application/pdf" })]);
      await waitFor(() => expect(bodyText()).toMatch(/deck\.pdf was not uploaded\. Storage is not configured/));
      expect(screen.queryAllByRole("listitem").filter((li) => /deck\.pdf/.test(li.textContent ?? ""))).toHaveLength(0);
    });

    it("removes an attachment", async () => {
      const onSave = vi.fn();
      const f = (name: string, id: string) => ({ kind: "file" as const, file_id: id, name, mime: "application/pdf", size_bytes: 1000 });
      render(<LinkedInHarness initial={[{ delay: 1, message: "m", file_attachments: [f("a.pdf", "id-aaaaaaaa"), f("b.pdf", "id-bbbbbbbb")] }]} onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      fireEvent.click(screen.getByRole("button", { name: /remove attachment a\.pdf/i }));
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[0][0][0].file_attachments.map((a: any) => a.name)).toEqual(["b.pdf"]);
      fireEvent.click(screen.getByRole("button", { name: /remove attachment b\.pdf/i }));
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[1][0][0].file_attachments).toBeUndefined(); // an empty list is not saved (undefined is dropped from the JSON)
    });

    it("loading a template brings its files; a step keeps at most three", async () => {
      const user = userEvent.setup();
      const onSave = vi.fn();
      const one = { kind: "file", file_id: "id-tpl00001", name: "Deck.pdf", mime: "application/pdf", size_bytes: 4000 };
      api.filterTemplates.mockResolvedValue([{ id: "t2", name: "With deck", message: "Deck text", type: "follow_up", attachments: [one, { ...one, file_id: "id-tpl00002" }, { ...one, file_id: "id-tpl00003" }, { ...one, file_id: "id-tpl00004" }] }]);
      render(<LinkedInHarness onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      const select = await templateSelect();
      await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
      await user.click(select);
      await user.click(await screen.findByRole("option", { name: "With deck" }));
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[0][0][0].message).toBe("Deck text");
      expect(onSave.mock.calls[0][0][0].file_attachments).toHaveLength(3);
    });

    it("a template of a type that cannot carry files brings none", async () => {
      const user = userEvent.setup();
      const onSave = vi.fn();
      api.filterTemplates.mockResolvedValue([{ id: "t3", name: "Note with file", message: "Hi", type: "connection_request", attachments: [{ kind: "pitch_deck" }] }]);
      render(<LinkedInHarness onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      const select = await templateSelect();
      await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
      await user.click(select);
      await user.click(await screen.findByRole("option", { name: "Note with file" }));
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[0][0][0]).not.toHaveProperty("file_attachments");
    });

    it("offers the pitch deck as 'Pitch deck (current)' only when the workspace has one, and saves a reference that resolves at send time", async () => {
      const onSave = vi.fn();
      api.attachConfig.mockResolvedValue({ limits: { max_files: 3, extensions: ["pdf", "pptx"], email_total_mb: 15, linkedin_total_mb: 15 }, pitch_deck: { available: true, name: "Series A.pdf", mime: "application/pdf", size_bytes: 3 * 1024 * 1024 } });
      render(<LinkedInHarness onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      const btn = await screen.findByRole("button", { name: /^Pitch deck \(current\)$/ });
      fireEvent.click(btn);
      expect(await screen.findByText(/Sends the deck that is current when the message goes out/)).toBeTruthy();
      expect((screen.getByRole("button", { name: /^Pitch deck \(current\)$/ }) as HTMLButtonElement).disabled).toBe(true); // not twice
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[0][0][0].file_attachments).toEqual([{ kind: "pitch_deck", name: "Series A.pdf", mime: "application/pdf", size_bytes: 3 * 1024 * 1024 }]);
    });

    it("a 16 MB deck is refused on LinkedIn (limit 15 MB) with the reason", async () => {
      api.attachConfig.mockResolvedValue({ limits: { max_files: 3, extensions: ["pdf"], email_total_mb: 15, linkedin_total_mb: 15 }, pitch_deck: { available: true, name: "Big.pdf", mime: "application/pdf", size_bytes: 16 * 1024 * 1024 } });
      render(<LinkedInHarness />);
      await screen.findByText("Initial Follow-up");
      fireEvent.click(await screen.findByRole("button", { name: /^Pitch deck \(current\)$/ }));
      await waitFor(() => expect(bodyText()).toMatch(/can carry 15 MB in total/));
    });

    it("the From Files menu lists allowed files and attaches the chosen one without a second upload", async () => {
      const user = userEvent.setup();
      const onSave = vi.fn();
      api.listFiles.mockResolvedValue({ files: [stored("Pricing.pdf", "application/pdf", 5000, "id-fromfiles1"), stored("notes.txt", "text/plain", 10, "id-fromfiles2")], total: 2 });
      render(<LinkedInHarness onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      await user.click(screen.getByRole("button", { name: /From Files/ }));
      expect(screen.queryByRole("menuitem", { name: /notes\.txt/ })).toBeNull();
      await user.click(await screen.findByRole("menuitem", { name: /Pricing\.pdf/ }));
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[0][0][0].file_attachments).toEqual([{ kind: "file", file_id: "id-fromfiles1", name: "Pricing.pdf", mime: "application/pdf", size_bytes: 5000 }]);
      expect(api.upload).not.toHaveBeenCalled();
    });

    it("no deliverability note on LinkedIn (it is an email matter)", async () => {
      render(<LinkedInHarness />);
      await screen.findByText("Initial Follow-up");
      expect(screen.queryByTestId("deliverability-note")).toBeNull();
    });
  });
});

describe("email follow-up modal", () => {
  const emails = (): EmailFollowUpMessage[] => [
    { delay: 1, delay_hours: 0, subject: "Subject one", message: "Email one" },
    { delay: 4, delay_hours: 2, subject: "Subject two", message: "Email two" },
  ];
  const accounts = [
    { id: "e1", email_address: "priya@northwind.example" },
    { id: "e2", email_address: "sales@northwind.example" },
  ];
  function EmailHarness({ initial = emails(), onSave = vi.fn(), emailAccounts = accounts, onCampaign = vi.fn() }: any) {
    const [campaign, setCampaign] = useState<any>({ id: "c1", workspace_id: "ws1", email_account_id: "e1" });
    const [qcRef] = useState(qc);
    return (
      <QueryClientProvider client={qcRef}>
      <MemoryRouter>
        <EmailFollowUpMessagesModal
          open
          onOpenChange={vi.fn()}
          initialMessages={initial}
          onSave={onSave}
          account={{ account_name: "Priya Shah" }}
          campaign={campaign}
          emailAccounts={emailAccounts}
          setCampaign={(u: any) => {
            setCampaign((p: any) => {
              const n = u(p);
              onCampaign(n);
              return n;
            });
          }}
        />
      </MemoryRouter>
      </QueryClientProvider>
    );
  }
  const subjectInput = () => screen.getByPlaceholderText(/quick question/i) as HTMLInputElement;
  const emailSave = () => screen.getByRole("button", { name: /save (sequence|follow-?ups|emails)/i });

  it("shows the sequence, the subject and the body of the selected email", async () => {
    render(<EmailHarness />);
    expect(await screen.findByText("Initial Follow-up")).toBeTruthy();
    expect(screen.getByText("Email 2")).toBeTruthy();
    expect(subjectInput().value).toBe("Subject one");
    expect((screen.getByRole("textbox", { name: /editor body 2000/i }) as HTMLTextAreaElement).value).toBe("Email one");
  });

  it("starts with one blank email when there is none", async () => {
    render(<EmailHarness initial={[]} />);
    await screen.findByText("Initial Follow-up");
    expect(subjectInput().value).toBe("");
  });

  it("parses a JSON string of messages", async () => {
    render(<EmailHarness initial={JSON.stringify(emails())} />);
    expect(await screen.findByText("Email 2")).toBeTruthy();
  });

  it("edits delay, subject and body, adds and removes, and saves the same objects", async () => {
    const onSave = vi.fn();
    render(<EmailHarness onSave={onSave} />);
    await screen.findByText("Initial Follow-up");
    fireEvent.change(subjectInput(), { target: { value: "New subject" } });
    fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "2" } });
    fireEvent.click(addBtn());
    await screen.findByText("Email 3");
    expect(subjectInput().value).toBe("");
    fireEvent.click(removeInRow("Email 2"));
    await waitFor(() => expect(screen.queryByText("Email 3")).toBeNull());
    expect(screen.getByText("Email 2")).toBeTruthy();
    fireEvent.click(emailSave());
    expect(onSave).toHaveBeenCalledWith([
      { delay: 2, delay_hours: 0, subject: "New subject", message: "Email one" },
      { delay: 1, delay_hours: 0, subject: "", message: "" },
    ]);
  });

  it("appends a smart tag to the subject", async () => {
    const user = userEvent.setup();
    render(<EmailHarness />);
    await screen.findByText("Initial Follow-up");
    await user.click(screen.getByRole("button", { name: /insert variable/i }));
    await user.click(await screen.findByRole("button", { name: "{{Lead First Name}}" }));
    expect(subjectInput().value).toBe("Subject one{{Lead First Name}}");
  });

  it("inserts an AI tag into the subject", async () => {
    const user = userEvent.setup();
    render(<EmailHarness />);
    await screen.findByText("Initial Follow-up");
    await user.click(screen.getByRole("button", { name: /ai var/i }));
    await user.type(await screen.findByPlaceholderText(/describe what the ai should write/i), "A short subject");
    await user.click(screen.getByRole("button", { name: /insert ai tag/i }));
    expect(subjectInput().value).toMatch(/^\{\{AI:[a-z0-9]+:A short subject\}\}$/);
  });

  it("loads a template's body and subject", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<EmailHarness onSave={onSave} />);
    await screen.findByText("Initial Follow-up");
    const select = await templateSelect();
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    await user.click(select);
    await user.click(await screen.findByRole("option", { name: "Warm intro" }));
    fireEvent.click(emailSave());
    expect(onSave.mock.calls[0][0][0]).toMatchObject({ message: "Body from template", subject: "Subject from template" });
  });

  it("changing the sending account updates the campaign and saves emailAccountId", async () => {
    const user = userEvent.setup();
    const onCampaign = vi.fn();
    render(<EmailHarness onCampaign={onCampaign} />);
    await screen.findByText("Initial Follow-up");
    await user.click(screen.getByRole("combobox", { name: /email account/i }));
    await user.click(await screen.findByRole("option", { name: "sales@northwind.example" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith("c1", { emailAccountId: "e2" }));
    expect(onCampaign).toHaveBeenCalledWith(expect.objectContaining({ email_account_id: "e2" }));
  });

  it("fetches the workspace's accounts itself when none were passed", async () => {
    api.listEmailAccounts.mockResolvedValue({ data: accounts, error: null });
    render(<EmailHarness emailAccounts={[]} />);
    await screen.findByText("Initial Follow-up");
    await waitFor(() => expect(api.listEmailAccounts).toHaveBeenCalledWith("ws1"));
  });

  it("says there are no email accounts when there are none", async () => {
    const user = userEvent.setup();
    render(<EmailHarness emailAccounts={[]} />);
    await screen.findByText("Initial Follow-up");
    await waitFor(() => expect(api.listEmailAccounts).toHaveBeenCalled());
    await user.click(screen.getByRole("combobox", { name: /email account/i }));
    expect(await screen.findByText(/No email accounts available/i)).toBeTruthy();
  });

  describe("attachments", () => {
    const pick = (files: File[]) => {
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { value: files, configurable: true });
      fireEvent.change(input);
    };
    it("shows the email limit (15 MB) and the deliverability note, and saves the uploaded file as a reference on the email", async () => {
      const onSave = vi.fn();
      api.upload.mockResolvedValue({ id: "id-email0001", name: "Proposal.pdf", mime: "application/pdf", size_bytes: 9000 });
      render(<EmailHarness onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      expect(document.body.textContent).toMatch(/15 MB in total for an email/);
      expect(screen.getByTestId("deliverability-note").textContent).toBe("Attachments on a first cold email can reduce deliverability. A link to the file is an alternative.");
      pick([new File(["x"], "Proposal.pdf", { type: "application/pdf" })]);
      await waitFor(() => expect(screen.getByRole("button", { name: /remove attachment Proposal\.pdf/i })).toBeTruthy());
      fireEvent.click(emailSave());
      expect(onSave.mock.calls[0][0][0].file_attachments).toEqual([{ kind: "file", file_id: "id-email0001", name: "Proposal.pdf", mime: "application/pdf", size_bytes: 9000 }]);
      // the other email has none
      expect(onSave.mock.calls[0][0][1]).not.toHaveProperty("file_attachments");
    });
    it("a 14 MB file fits an email and the deliverability note does not block it", async () => {
      api.upload.mockResolvedValue({ id: "id-email0002", name: "Big.pdf", mime: "application/pdf", size_bytes: 14 * 1024 * 1024 });
      render(<EmailHarness />);
      await screen.findByText("Initial Follow-up");
      const big = new File([new Uint8Array(1)], "Big.pdf", { type: "application/pdf" });
      Object.defineProperty(big, "size", { value: 14 * 1024 * 1024 });
      pick([big]);
      await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
    });
    it("a file over the email total but within Files is not uploaded: it says to send a link instead", async () => {
      render(<EmailHarness />);
      await screen.findByText("Initial Follow-up");
      const big = new File([new Uint8Array(1)], "Huge.pdf", { type: "application/pdf" });
      Object.defineProperty(big, "size", { value: 17 * 1024 * 1024 });
      pick([big]);
      await waitFor(() => expect(document.body.textContent).toMatch(/This file is too big to attach to an email\. Send a link to it instead\./));
      expect(api.upload).not.toHaveBeenCalled();
    });
    it("loading an email template brings its subject, text and files", async () => {
      const user = userEvent.setup();
      const onSave = vi.fn();
      api.listTemplates.mockResolvedValue({ data: [{ id: "t9", name: "Deck email", message: "Body", subject: "Our deck", type: "email", attachments: [{ kind: "pitch_deck" }] }], error: null });
      render(<EmailHarness onSave={onSave} />);
      await screen.findByText("Initial Follow-up");
      const select = await templateSelect();
      await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
      await user.click(select);
      await user.click(await screen.findByRole("option", { name: "Deck email" }));
      fireEvent.click(emailSave());
      expect(onSave.mock.calls[0][0][0]).toMatchObject({ message: "Body", subject: "Our deck", file_attachments: [{ kind: "pitch_deck" }] });
    });
  });
});
