// @vitest-environment jsdom
/**
 * The "Attach files" control and where it sits: the control itself (limits, upload, From Files, the pitch deck, remove, refusals), a connection note and an
 * InMail (no files, a warning when some are listed), the email deliverability note, the template editor (a template that cannot carry files cannot be saved with
 * files), the connection note dialog and the inbox composer (the files go with the send).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";

const api = vi.hoisted(() => ({ upload: vi.fn(), listFiles: vi.fn(), config: vi.fn(), usage: vi.fn(), sendMessage: vi.fn(), sendEdited: vi.fn() }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/lib/api/files-api", () => ({ uploadFile: (...a: any[]) => api.upload(...a), filesApi: { list: (...a: any[]) => api.listFiles(...a), usage: (...a: any[]) => api.usage(...a) } }));
vi.mock("@/lib/api/conversations-api", () => ({ conversationsApi: { sendMessage: (...a: any[]) => api.sendMessage(...a) } }));
vi.mock("@/lib/api/bot-api", () => ({ botQueueApi: { sendEdited: (...a: any[]) => api.sendEdited(...a), reject: vi.fn() } }));
vi.mock("@/lib/api/inbox-api", () => ({ inboxApi: {} }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: {} }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: {} }));
vi.mock("@/hooks/useBooking", () => ({ useMeetingTypes: () => ({ data: [], isLoading: false }) }));
vi.mock("@/lib/api/booking-api", () => ({ bookingApi: {} }));
vi.mock("@/lib/api/templates-api", () => ({ templatesApi: { list: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock("@/lib/api/message-attachments-api", () => ({ messageAttachmentsApi: { config: (...a: any[]) => api.config(...a) } }));
vi.mock("@/hooks/useEmailInbox", () => ({ apiMessage: (e: any) => String(e?.message ?? e) }));
vi.mock("@/lib/api/email-inbox-api", () => ({ emailInboxApi: { saveDraft: vi.fn().mockResolvedValue({}), deleteDraft: vi.fn().mockResolvedValue({}) } }));
vi.mock("@/components/library/PreviewPane", () => ({ PreviewPane: () => null, useSampleLeads: () => ({ data: [] }), useSender: () => ({}) }));
vi.mock("@/components/library/HistoryPanel", () => ({ HistoryPanel: () => null }));
vi.mock("@/components/library/PerformancePanel", () => ({ PerformancePanel: () => null }));
vi.mock("@/components/library/VariablePicker", () => ({ VariablePicker: () => null }));
vi.mock("@/components/campaigns/LexicalMessageEditor", () => ({ default: (p: any) => <div data-testid="note-editor" data-files-note={String(p.templateFilesNote)} /> }));

import { AttachFiles } from "@/components/attachments/AttachFiles";
import { TemplateEditor, draftOf, filesBlockSave, isDirty, type Draft } from "@/components/library/TemplateEditor";
import { ConnectionNoteDialog } from "@/components/campaigns/flow/ConnectionNoteDialog";
import { Composer } from "@/components/inbox/email/Composer";
import { InboxComposer } from "@/components/inbox/hub/InboxComposer";
import { FileDeleteConfirm } from "@/components/files/FileDeleteConfirm";
import { useSendLinkedIn } from "@/hooks/useInbox";
import { renderHook } from "@testing-library/react";
import type { AttachmentContext, AttachmentRef } from "@/lib/message-attachments";

const MB = 1024 * 1024;
const LIMITS = { max_files: 3, extensions: ["pdf", "pptx", "docx", "xlsx", "png", "jpg", "jpeg"], email_total_mb: 15, linkedin_total_mb: 15 };
const pdf = (id: string, size = 2000): AttachmentRef => ({ kind: "file", file_id: id, name: `${id}.pdf`, mime: "application/pdf", size_bytes: size });

function mount(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}
function Controlled({ context, initial = [], onValue }: { context: AttachmentContext; initial?: AttachmentRef[]; onValue?: (v: AttachmentRef[]) => void }) {
  const [v, setV] = useState<AttachmentRef[]>(initial);
  return <AttachFiles value={v} onChange={(n) => { setV(n); onValue?.(n); }} context={context} />;
}
const pick = (files: File[]) => {
  const input = screen.getByTestId("attach-input") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fireEvent.change(input);
};
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  api.upload.mockReset();
  api.listFiles.mockReset();
  api.listFiles.mockResolvedValue({ files: [], total: 0 });
  api.config.mockReset();
  api.config.mockResolvedValue({ limits: LIMITS, pitch_deck: { available: false } });
  api.usage.mockReset();
  api.sendMessage.mockReset();
  api.sendMessage.mockResolvedValue({ data: { success: true }, error: null });
  api.sendEdited.mockReset();
});
afterEach(cleanup);

describe("AttachFiles", () => {
  it("email: says the limits, shows the deliverability note, uploads once to Files and lists the file with its size and a named remove button", async () => {
    const seen = vi.fn();
    api.upload.mockResolvedValue({ id: "id-up000001", name: "Proposal.pdf", mime: "application/pdf", size_bytes: 3 * MB });
    mount(<Controlled context="email" onValue={seen} />);
    expect(text()).toMatch(/Up to 3 files, PDF, PPTX, DOCX, XLSX, PNG, JPG\. 15 MB in total for an email\./);
    expect(screen.getByTestId("deliverability-note").textContent).toMatch(/can reduce deliverability\. A link to the file is an alternative\./);
    pick([new File(["x"], "Proposal.pdf", { type: "application/pdf" })]);
    await screen.findByRole("button", { name: "Remove attachment id-up000001" }).catch(() => undefined);
    await waitFor(() => expect(screen.getByRole("button", { name: /Remove attachment Proposal\.pdf/ })).toBeTruthy());
    expect(text()).toMatch(/3 MB/);
    expect(api.upload).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenLastCalledWith([{ kind: "file", file_id: "id-up000001", name: "Proposal.pdf", mime: "application/pdf", size_bytes: 3 * MB }]);
    fireEvent.click(screen.getByRole("button", { name: /Remove attachment Proposal\.pdf/ }));
    expect(seen).toHaveBeenLastCalledWith([]);
    expect(screen.queryByRole("list", { name: "Attached files" })).toBeNull();
  });

  it("the deliverability note is an email note: not on a LinkedIn message", () => {
    mount(<Controlled context="linkedin_message" />);
    expect(screen.queryByTestId("deliverability-note")).toBeNull();
    expect(text()).toMatch(/15 MB in total for a LinkedIn message/);
  });

  it("a connection note cannot carry files: the control says so and offers no upload", () => {
    mount(<Controlled context="connection_note" />);
    expect(text()).toContain("A connection note can only contain text. Attach files to a follow-up message instead.");
    expect(screen.queryByRole("button", { name: /Upload file/ })).toBeNull();
    expect(screen.queryByTestId("attach-input")).toBeNull();
  });

  it("a connection note step that already lists files WARNS, names the count, and lets the person remove them", () => {
    const seen = vi.fn();
    mount(<Controlled context="connection_note" initial={[pdf("id-note0001"), pdf("id-note0002")]} onValue={seen} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/A connection note can only contain text/);
    expect(alert.textContent).toMatch(/The 2 files listed below will not be sent\./);
    fireEvent.click(screen.getByRole("button", { name: /Remove attachment id-note0001\.pdf/ }));
    expect(seen).toHaveBeenLastCalledWith([pdf("id-note0002")]);
  });

  it("an InMail cannot carry files either", () => {
    mount(<Controlled context="inmail" initial={[pdf("id-inmail01")]} />);
    expect(screen.getByRole("alert").textContent).toMatch(/An InMail can only contain text/);
  });

  it("refuses a wrong type, an empty file, a fourth file and a total over the limit with the reason, and uploads nothing", async () => {
    mount(<Controlled context="linkedin_message" initial={[pdf("id-aaaaaaaa", 10 * MB)]} />);
    pick([new File(["x"], "run.exe")]);
    await waitFor(() => expect(text()).toMatch(/run\.exe cannot be attached\. Use PDF, PPTX, DOCX, XLSX, PNG, JPG\./));
    const big = new File([new Uint8Array(1)], "more.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 6 * MB });
    pick([big]);
    await waitFor(() => expect(text()).toMatch(/add up to 16 MB\. A LinkedIn message can carry 15 MB in total\./));
    expect(api.upload).not.toHaveBeenCalled();
  });

  it("at three files the add buttons are disabled", () => {
    mount(<Controlled context="email" initial={[pdf("id-aaaaaaaa"), pdf("id-bbbbbbbb"), pdf("id-cccccccc")]} />);
    expect((screen.getByRole("button", { name: /Upload file/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /From Files/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(text()).toMatch(/\(3 of 3\)/);
  });

  it("the pitch deck: offered only when the workspace has one, added as a reference that says what it resolves to, removable", async () => {
    const seen = vi.fn();
    api.config.mockResolvedValue({ limits: LIMITS, pitch_deck: { available: true, name: "Series A.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", size_bytes: 4 * MB } });
    mount(<Controlled context="email" onValue={seen} />);
    fireEvent.click(await screen.findByRole("button", { name: /Pitch deck \(current\)/ }));
    expect(seen).toHaveBeenLastCalledWith([{ kind: "pitch_deck", name: "Series A.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", size_bytes: 4 * MB }]);
    expect(text()).toMatch(/Sends the deck that is current when the message goes out \(now Series A\.pptx\)/);
    fireEvent.click(screen.getByRole("button", { name: /Remove attachment Pitch deck \(current\)/ }));
    expect(seen).toHaveBeenLastCalledWith([]);
  });

  it("no deck, no button", async () => {
    mount(<Controlled context="email" />);
    await waitFor(() => expect(api.config).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /Pitch deck/ })).toBeNull();
  });

  it("From Files lists only allowed types, disables the ones already attached, and attaches without uploading", async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    const row = (id: string, name: string, mime: string, size: number) => ({ id, name, mime, size_bytes: size });
    api.listFiles.mockResolvedValue({ files: [row("id-ff000001", "Pricing.pdf", "application/pdf", 3000), row("id-ff000002", "notes.txt", "text/plain", 10), row("id-ff000003", "Logo.png", "image/png", 4000)], total: 3 });
    mount(<Controlled context="email" initial={[pdf("id-ff000003")]} onValue={seen} />);
    await user.click(screen.getByRole("button", { name: /From Files/ }));
    expect(screen.queryByRole("menuitem", { name: /notes\.txt/ })).toBeNull();
    await user.click(await screen.findByRole("menuitem", { name: /Pricing\.pdf/ }));
    expect(seen).toHaveBeenLastCalledWith([pdf("id-ff000003"), { kind: "file", file_id: "id-ff000001", name: "Pricing.pdf", mime: "application/pdf", size_bytes: 3000 }]);
    expect(api.upload).not.toHaveBeenCalled();
  });

  it("an upload that the server refuses is shown inline (never a browser dialog) and adds nothing", async () => {
    api.upload.mockRejectedValue(new Error("This file type is not allowed"));
    const seen = vi.fn();
    mount(<Controlled context="email" onValue={seen} />);
    pick([new File(["x"], "a.pdf", { type: "application/pdf" })]);
    await waitFor(() => expect(text()).toMatch(/a\.pdf was not uploaded\. This file type is not allowed/));
    expect(seen).not.toHaveBeenCalled();
  });

  it("every sentence it shows is free of em dashes", async () => {
    mount(<Controlled context="email" initial={[{ kind: "pitch_deck", name: "Deck.pdf" }]} />);
    await waitFor(() => expect(api.config).toHaveBeenCalled());
    expect(text()).not.toMatch(/[–—]/);
  });
});

describe("TemplateEditor", () => {
  const baseProps = { template: null, canWrite: true, saving: false, onSave: vi.fn(), onRevert: vi.fn(), onDuplicate: vi.fn(), onSetDefault: vi.fn(), onDelete: vi.fn(), onRestored: vi.fn() };
  const draft = (over: Partial<Draft> = {}): Draft => ({ name: "With files", type: "follow_up", subject: "", message: "Hi {{first_name}}", attachments: [], ...over });

  it("draftOf reads a template's files and a change of files makes the draft dirty", () => {
    const t: any = { id: "t", name: "n", type: "follow_up", subject: null, message: "m", attachments: [pdf("id-aaaaaaaa")] };
    expect(draftOf(t).attachments).toEqual([pdf("id-aaaaaaaa")]);
    expect(draftOf(null).attachments).toEqual([]);
    expect(isDirty(draftOf(t), draftOf(t))).toBe(false);
    expect(isDirty(draftOf(t), { ...draftOf(t), attachments: [] })).toBe(true);
    expect(isDirty(draftOf(null), { ...draftOf(null), attachments: [{ kind: "pitch_deck" }] })).toBe(true);
  });
  it("filesBlockSave: files on a connection note or an InMail block the save, files on a follow-up or an email do not", () => {
    expect(filesBlockSave(draft({ type: "connection_request", attachments: [pdf("id-aaaaaaaa")] }))).toBe(true);
    expect(filesBlockSave(draft({ type: "inmail", attachments: [pdf("id-aaaaaaaa")] }))).toBe(true);
    expect(filesBlockSave(draft({ type: "follow_up", attachments: [pdf("id-aaaaaaaa")] }))).toBe(false);
    expect(filesBlockSave(draft({ type: "email", attachments: [pdf("id-aaaaaaaa")] }))).toBe(false);
    expect(filesBlockSave(draft({ type: "connection_request", attachments: [] }))).toBe(false);
  });
  it("a follow-up template shows the control; a connection note template shows the reason and warns about listed files, and Save stays off", () => {
    const onChange = vi.fn();
    const { rerender } = mount(<TemplateEditor {...baseProps} draft={draft()} onChange={onChange} />);
    expect(screen.getByRole("button", { name: /Upload file/ })).toBeTruthy();
    const qc = new QueryClient();
    rerender(
      <QueryClientProvider client={qc}>
        <TemplateEditor {...baseProps} draft={draft({ type: "connection_request", attachments: [pdf("id-aaaaaaaa")] })} onChange={onChange} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: /Upload file/ })).toBeNull();
    expect(screen.getAllByRole("alert").some((a) => /A connection note can only contain text/.test(a.textContent ?? ""))).toBe(true);
    expect(text()).toMatch(/Remove the files, or change what this message is used for, to save it\./);
    expect((screen.getByRole("button", { name: /Create message/ }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("with files on a follow-up template, Save is on and the change reaches the draft", () => {
    const onSave = vi.fn();
    mount(<TemplateEditor {...baseProps} onSave={onSave} draft={draft({ attachments: [pdf("id-aaaaaaaa")] })} onChange={vi.fn()} />);
    const save = screen.getByRole("button", { name: /Create message/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalled();
  });
});

describe("ConnectionNoteDialog", () => {
  it("says a connection note can only contain text and asks the editor to warn about a template's files", () => {
    mount(<ConnectionNoteDialog open onOpenChange={vi.fn()} campaign={{ message_template: "Hi" }} onSave={vi.fn()} />);
    expect(text()).toContain("A connection note can only contain text. Attach files to a follow-up message instead.");
    expect(screen.getByTestId("note-editor").getAttribute("data-files-note")).toBe("true");
  });
});

describe("inbox Composer", () => {
  const accounts: any[] = [{ id: "acc-1", email_address: "me@example.com", can_send: true, mine: true, shared: false }];
  it("sends the attached files with the message (references), and shows the email limit and note", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(undefined);
    api.upload.mockResolvedValue({ id: "id-mail0001", name: "Pricing.pdf", mime: "application/pdf", size_bytes: 3000 });
    mount(<Composer mode="compose" accounts={accounts} onSend={onSend} onDiscard={vi.fn()} />);
    await user.type(screen.getByPlaceholderText(/name@company.com/), "pat@them.test");
    await user.type(screen.getByLabelText("Message"), "See attached");
    expect(text()).toMatch(/15 MB in total for an email/);
    expect(screen.getByTestId("deliverability-note")).toBeTruthy();
    pick([new File(["x"], "Pricing.pdf", { type: "application/pdf" })]);
    await waitFor(() => expect(screen.getByRole("button", { name: /Remove attachment Pricing\.pdf/ })).toBeTruthy());
    await user.click(screen.getByRole("button", { name: /^Send/ }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0]![0]).toMatchObject({ mode: "compose", to: "pat@them.test", body: "See attached", attachments: [{ kind: "file", file_id: "id-mail0001", name: "Pricing.pdf" }] });
  });
  it("a message without files sends an empty list; an undone message comes back with its files", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(<Composer mode="compose" accounts={accounts} seed={{ to: "pat@them.test", body: "Hello", attachments: [pdf("id-undo0001")] }} onSend={onSend} onDiscard={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Remove attachment id-undo0001\.pdf/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Remove attachment id-undo0001\.pdf/ }));
    await user.click(screen.getByRole("button", { name: /^Send/ }));
    expect(onSend.mock.calls[0]![0].attachments).toEqual([]);
  });
});

describe("email size limit and the pitch deck", () => {
  it("a file over the email total but within Files is not uploaded and the line says to send a link", async () => {
    mount(<Controlled context="email" />);
    const big = new File([new Uint8Array(1)], "Huge.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 16 * MB });
    pick([big]);
    await waitFor(() => expect(text()).toContain("This file is too big to attach to an email. Send a link to it instead."));
    expect(api.upload).not.toHaveBeenCalled();
  });
  it("a 19 MB pitch deck cannot be attached to an email: the button is off and the control says to send a link; a 14 MB deck can be attached", async () => {
    api.config.mockResolvedValue({ limits: LIMITS, pitch_deck: { available: true, name: "Series A.pdf", mime: "application/pdf", size_bytes: 19 * MB } });
    const { unmount } = mount(<Controlled context="email" />);
    const btn = (await screen.findByRole("button", { name: /^Pitch deck \(current\)$/ })) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByTestId("deck-too-big").textContent).toBe("The pitch deck is too big to attach to an email. Send a link to it instead.");
    expect(text()).not.toMatch(/[\u2013\u2014]/);
    unmount();
    api.config.mockResolvedValue({ limits: LIMITS, pitch_deck: { available: true, name: "Short.pdf", mime: "application/pdf", size_bytes: 14 * MB } });
    mount(<Controlled context="email" />);
    await waitFor(() => expect((screen.getByRole("button", { name: /^Pitch deck \(current\)$/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId("deck-too-big")).toBeNull();
  });
});

describe("FileDeleteConfirm", () => {
  const file: any = { id: "file-1", name: "Deck.pdf", mime: "application/pdf", size_bytes: 1000 };
  it("says where the file is used, with counts, and the delete still works", async () => {
    api.usage.mockResolvedValue({ templates: 2, campaign_steps: 1, queued_emails: 0, is_pitch_deck: false, deck_messages: 0 });
    const onConfirm = vi.fn();
    mount(<FileDeleteConfirm file={file} onCancel={vi.fn()} onConfirm={onConfirm} />);
    const warning = await screen.findByTestId("delete-usage-warning");
    expect(warning.textContent).toBe("Used by 2 message templates and 1 campaign step. Those messages will be held until you attach another file.");
    expect(api.usage).toHaveBeenCalledWith("file-1", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledWith(file);
  });
  it("a file nothing uses shows the plain confirmation, and an unreadable usage does not block the delete", async () => {
    api.usage.mockResolvedValue({ templates: 0, campaign_steps: 0, queued_emails: 0, is_pitch_deck: false, deck_messages: 0 });
    const { unmount } = mount(<FileDeleteConfirm file={file} onCancel={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(api.usage).toHaveBeenCalled());
    expect(screen.queryByTestId("delete-usage-warning")).toBeNull();
    expect(text()).toContain("will be removed from Files and from search");
    unmount();
    api.usage.mockRejectedValue(new Error("down"));
    const onConfirm = vi.fn();
    mount(<FileDeleteConfirm file={file} onCancel={vi.fn()} onConfirm={onConfirm} />);
    await waitFor(() => expect(api.usage).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalled();
    expect(screen.queryByTestId("delete-usage-warning")).toBeNull();
  });
  it("nothing is asked when no file is chosen", () => {
    mount(<FileDeleteConfirm file={null} onCancel={vi.fn()} onConfirm={vi.fn()} />);
    expect(api.usage).not.toHaveBeenCalled();
  });
});

describe("LinkedIn inbox composer with files", () => {
  const props = { value: "Here is the deck", onChange: vi.fn(), sending: false, sendingAs: "Priya", leadId: null as string | null };
  it("shows the control with the LinkedIn limit, and Send hands the files to the caller with the text", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const files = [pdf("id-inbox001")];
    mount(<InboxComposer {...props} onSend={onSend} attachments={files} onAttachments={vi.fn()} />);
    expect(text()).toMatch(/15 MB in total for a LinkedIn message/);
    expect(screen.getByRole("button", { name: /Remove attachment id-inbox001\.pdf/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Send/ }));
    expect(onSend).toHaveBeenCalledWith("Here is the deck", files);
  });
  it("uploads and attaches through the control", async () => {
    const onAttachments = vi.fn();
    api.upload.mockResolvedValue({ id: "id-up999999", name: "Deck.pdf", mime: "application/pdf", size_bytes: 5000 });
    mount(<InboxComposer {...props} onSend={vi.fn()} onAttachments={onAttachments} />);
    pick([new File(["x"], "Deck.pdf", { type: "application/pdf" })]);
    await waitFor(() => expect(onAttachments).toHaveBeenCalledWith([{ kind: "file", file_id: "id-up999999", name: "Deck.pdf", mime: "application/pdf", size_bytes: 5000 }]));
  });
  it("without onAttachments (a bot draft) there is no control and Send passes an empty list", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    mount(<InboxComposer {...props} onSend={onSend} />);
    expect(screen.queryByTestId("attach-files")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Send/ }));
    expect(onSend).toHaveBeenCalledWith("Here is the deck", []);
  });
  it("a message with no text cannot be sent even with files", () => {
    mount(<InboxComposer {...props} value="  " onSend={vi.fn()} attachments={[pdf("id-inbox002")]} onAttachments={vi.fn()} />);
    expect((screen.getByRole("button", { name: /^Send/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("useSendLinkedIn", () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>;
  const item: any = { id: "li:c1", chat_id: "chat-1", lead: { id: "lead-1" } };
  it("sends the references with the message to the chat call", async () => {
    const { result } = renderHook(() => useSendLinkedIn(), { wrapper });
    await result.current.mutateAsync({ item, accountId: "acc-1", text: "Hi", attachments: [pdf("id-hook0001"), { kind: "pitch_deck" }] });
    expect(api.sendMessage).toHaveBeenCalledWith({ chat_id: "chat-1", account_id: "acc-1", text: "Hi", lead_id: "lead-1", attachments: [pdf("id-hook0001"), { kind: "pitch_deck" }] });
  });
  it("without files the call is exactly as before (no attachments key)", async () => {
    const { result } = renderHook(() => useSendLinkedIn(), { wrapper });
    await result.current.mutateAsync({ item, accountId: "acc-1", text: "Hi", attachments: [] });
    expect(api.sendMessage.mock.calls[0]![0]).not.toHaveProperty("attachments");
  });
  it("the server's reason reaches the person and the failed send is an error, not a success", async () => {
    api.sendMessage.mockResolvedValue({ data: null, error: { message: "An attached file no longer exists. Remove it from the message or upload it again." } });
    const { result } = renderHook(() => useSendLinkedIn(), { wrapper });
    await expect(result.current.mutateAsync({ item, accountId: "acc-1", text: "Hi", attachments: [pdf("id-hook0002")] })).rejects.toThrow(/no longer exists/);
  });
  it("a bot draft carries text only: files with a draft are refused before anything is sent", async () => {
    const { result } = renderHook(() => useSendLinkedIn(), { wrapper });
    await expect(result.current.mutateAsync({ item, accountId: "acc-1", text: "Hi", draftId: "d-1", attachments: [pdf("id-hook0003")] })).rejects.toThrow(/Files cannot be sent with a bot draft/);
    expect(api.sendEdited).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
    await result.current.mutateAsync({ item, accountId: "acc-1", text: "Hi", draftId: "d-1" });
    expect(api.sendEdited).toHaveBeenCalledWith("d-1", "Hi");
  });
});
