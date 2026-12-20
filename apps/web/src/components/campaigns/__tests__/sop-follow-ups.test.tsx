// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const api = vi.hoisted(() => ({ sopDocs: vi.fn(), sampleLeads: vi.fn(), preview: vi.fn() }));
vi.mock("@/lib/api/follow-ups-api", () => ({ followUpsApi: api }));
vi.mock("@/lib/api", () => ({ campaignsApi: { update: vi.fn() }, accountsApi: { listEmailAccounts: vi.fn() }, templatesApi: { list: vi.fn() } }));
vi.mock("@/api/entities", () => ({ MessageTemplate: { filter: vi.fn().mockResolvedValue([]) }, Lead: { filter: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/api/appwriteClient", () => ({ storage: { createFile: vi.fn() }, BUCKETS: { chat_attachments: "chat_attachments" }, ID: { unique: () => "uid" } }));
vi.mock("../LexicalMessageEditor", async () => ({ default: (await import("./mock-editor")).MockEditor }));
// the attach control has its own tests (follow-ups.test.tsx, components/attachments); these tests are about something else
vi.mock("@/components/attachments/AttachFiles", () => ({ AttachFiles: () => null }));

import FollowUpMessagesModal, { type FollowUpMessage } from "../FollowUpMessagesModal";
import EmailFollowUpMessagesModal from "../EmailFollowUpMessagesModal";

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

const DOCS = [
  { id: "d1", title: "Follow-up SOP", version: 3, updated_at: null },
  { id: "d2", title: "Tone of voice", version: 1, updated_at: null },
];
const LEADS = [
  { id: "l1", name: "Jordan Lee", headline: "Head of Sales", company: "Northwind", status: "accepted" },
  { id: "l2", name: "Sam Rivera", headline: "", company: "", status: "accepted" },
];
const PREVIEW_AI = {
  source: "ai", subject: null, fallback_subject: null, extras: "ok", would_retry: false, text: "Hi Jordan, as Head of Sales at Northwind you may like a short call.", reason: null, detail: null,
  facts: [{ source: "lead", quote: "Head of Sales at Northwind" }], docs: [{ id: "d1", title: "Follow-up SOP", version: 3 }], model: "m", fallback_text: "Hi Jordan, template", lead: { id: "l1", name: "Jordan Lee" }, sender_name: "Priya Shah",
};

beforeEach(() => {
  api.sopDocs.mockResolvedValue(DOCS);
  api.sampleLeads.mockResolvedValue(LEADS);
  api.preview.mockResolvedValue(PREVIEW_AI);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const msgs = (): FollowUpMessage[] => [
  { delay: 1, delay_hours: 0, message: "Hi {{first_name}}, template one" },
  { delay: 3, message: "Second message" },
];
function Harness({ initial = msgs(), onSave = vi.fn(), campaignId = "camp-1" }: { initial?: FollowUpMessage[]; onSave?: any; campaignId?: string }) {
  return (
    <MemoryRouter>
      <FollowUpMessagesModal open onOpenChange={vi.fn()} initialMessages={initial} onSave={onSave} account={{ account_name: "Priya Shah" }} campaignId={campaignId} />
    </MemoryRouter>
  );
}
const aiCard = () => screen.getByRole("radio", { name: /pluto follow-ups/i });
const selfCard = () => screen.getByRole("radio", { name: /write it myself/i });
const save = () => screen.getByRole("button", { name: /save follow-ups/i });

describe("follow-up modal: Pluto follow-ups", () => {
  it("offers the two ways to write a message, with Write it myself selected for an existing message", async () => {
    render(<Harness />);
    expect(await screen.findByRole("radiogroup", { name: /how this message is written/i })).toBeTruthy();
    expect(selfCard().getAttribute("aria-checked")).toBe("true");
    expect(aiCard().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText(/what the ai reads/i)).toBeNull();
    expect(api.sopDocs).not.toHaveBeenCalled();
  });

  it("saving without touching it keeps the messages exactly as they were (no new fields)", async () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    await screen.findByRole("radiogroup");
    fireEvent.click(save());
    expect(onSave).toHaveBeenCalledWith(msgs());
    expect(JSON.stringify(onSave.mock.calls[0][0])).not.toMatch(/ai_sop|ai_goal|sop_doc_ids|mode/);
  });

  it("choosing the AI mode explains what it reads, lists the SOP docs with links, and calls the template the fallback", async () => {
    render(<Harness />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    expect(await screen.findByText(/what the ai reads/i)).toBeTruthy();
    expect(screen.getByText(/your sop documents marked for follow-ups/i)).toBeTruthy();
    expect(screen.getByText(/the lead.s linkedin profile/i)).toBeTruthy();
    expect(screen.getByText(/fallback text below is sent instead/i)).toBeTruthy();
    expect(screen.getByText(/including their About text and recent posts/i)).toBeTruthy();
    expect(screen.getByText(/tries again on the next cycles \(up to 3 times\)/i)).toBeTruthy();
    const docs = await screen.findByTestId("sop-docs");
    const link = within(docs).getByRole("link", { name: "Follow-up SOP" });
    expect(link.getAttribute("href")).toBe("/docs/d1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(within(docs).getByText(/every document marked for follow-ups \(2\)/i)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /editor body 2000/i })).toBeTruthy();
    expect(screen.getByTestId("sop-fallback-note").textContent).toMatch(/required: the fallback message below is sent, with the lead's name and company filled in/i);
  });

  it("warns, with a link to Docs, when no document is marked for Follow-ups", async () => {
    api.sopDocs.mockResolvedValue([]);
    render(<Harness />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    const warn = await screen.findByText(/no document is marked for follow-ups/i);
    const box = warn.closest("[role=alert]") as HTMLElement;
    expect(within(box).getByRole("link", { name: /open docs/i }).getAttribute("href")).toBe("/docs");
    expect(within(box).getByText(/every lead would get your fallback text/i)).toBeTruthy();
  });

  it("saves mode, goal and the chosen docs, and the rail says which message is written by AI", async () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    await screen.findByTestId("sop-docs");
    fireEvent.change(screen.getByLabelText(/^goal/i), { target: { value: "Ask if they saw my note" } });
    fireEvent.click(screen.getByLabelText(/every document marked for follow-ups/i));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Use Tone of voice" })); // both are ticked after unticking "every", this removes one
    expect(screen.getByText(/after they connect, written by ai/i)).toBeTruthy();
    fireEvent.click(save());
    expect(onSave).toHaveBeenCalledWith([
      { delay: 1, delay_hours: 0, message: "Hi {{first_name}}, template one", mode: "ai_sop", ai_goal: "Ask if they saw my note", sop_doc_ids: ["d1"] },
      { delay: 3, message: "Second message" },
    ]);
  });

  it("refuses to save an AI message without fallback text and says why", async () => {
    const onSave = vi.fn();
    render(<Harness initial={[{ delay: 1, message: "", mode: "ai_sop", ai_goal: "Ask for a call" }]} onSave={onSave} />);
    await screen.findByTestId("sop-docs");
    fireEvent.click(save());
    expect(onSave).not.toHaveBeenCalled();
    expect((await screen.findAllByText(/write the fallback text for message 1/i)).length).toBeGreaterThan(0);
  });

  it("going back to Write it myself drops the AI settings", async () => {
    const onSave = vi.fn();
    render(<Harness initial={[{ delay: 1, message: "Own text", mode: "ai_sop", ai_goal: "x", sop_doc_ids: ["d1"] }]} onSave={onSave} />);
    await screen.findByTestId("sop-docs");
    expect(aiCard().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(selfCard());
    expect(screen.queryByTestId("sop-docs")).toBeNull();
    fireEvent.click(save());
    expect(onSave).toHaveBeenCalledWith([{ delay: 1, message: "Own text" }]);
    expect(JSON.stringify(onSave.mock.calls[0][0])).not.toMatch(/ai_sop|ai_goal|sop_doc_ids/);
  });
});

describe("preview for a lead", () => {
  const open = async (props: Partial<Parameters<typeof Harness>[0]> = {}) => {
    render(<Harness {...props} />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    return screen.findByTestId("sop-preview");
  };

  it("sends the chosen lead, the step and the fallback text to the preview, and shows the text with the facts it used", async () => {
    const box = await open();
    fireEvent.click(await within(box).findByRole("button", { name: /jordan lee/i }));
    fireEvent.click(within(box).getByRole("button", { name: /preview for a lead/i }));
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
    expect(api.preview).toHaveBeenCalledWith({ campaign_id: "camp-1", lead_id: "l1", step_index: 0, step: { message: "Hi {{first_name}}, template one" } });
    const result = await screen.findByTestId("sop-preview-result");
    expect(within(result).getByText(/as Head of Sales at Northwind you may like/)).toBeTruthy();
    expect(within(result).getByText("Written by AI")).toBeTruthy();
    expect(within(result).getByText("Facts it used")).toBeTruthy();
    expect(within(result).getByText(/“Head of Sales at Northwind”/)).toBeTruthy();
    expect(within(result).getByText("Lead's profile")).toBeTruthy();
    expect(within(result).getByText(/nothing was sent/i)).toBeTruthy();
  });

  it("the preview button needs a lead; searching reloads the leads", async () => {
    const box = await open();
    const btn = within(box).getByRole("button", { name: /preview for a lead/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(within(box).getByLabelText(/search leads by name/i), { target: { value: "sam" } });
    await waitFor(() => expect(api.sampleLeads).toHaveBeenCalledWith("camp-1", "sam", expect.anything()));
  });

  it("shows the fallback result with the reason when the AI could not write a safe message", async () => {
    api.preview.mockResolvedValue({ ...PREVIEW_AI, source: "fallback", text: "Hi Jordan, template", reason: "no_sop", detail: "No document is marked for follow-ups, so there is no SOP to follow.", facts: [] });
    const box = await open();
    fireEvent.click(await within(box).findByRole("button", { name: /jordan lee/i }));
    fireEvent.click(within(box).getByRole("button", { name: /preview for a lead/i }));
    const result = await screen.findByTestId("sop-preview-result");
    expect(within(result).getByText("Fallback text used")).toBeTruthy();
    expect(within(result).getByText(/no sop to follow/i)).toBeTruthy();
    expect(within(result).queryByText("Facts it used")).toBeNull();
  });

  it("says so when too many previews were asked for", async () => {
    api.preview.mockRejectedValue(Object.assign(new Error("x"), { status: 429 }));
    const box = await open();
    fireEvent.click(await within(box).findByRole("button", { name: /jordan lee/i }));
    fireEvent.click(within(box).getByRole("button", { name: /preview for a lead/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/wait a minute/i);
  });

  it("without a campaign the preview asks to save the campaign first", async () => {
    render(
      <MemoryRouter>
        <FollowUpMessagesModal open onOpenChange={vi.fn()} initialMessages={msgs()} onSave={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    expect(await screen.findByText(/save the campaign first/i)).toBeTruthy();
    expect(api.sampleLeads).not.toHaveBeenCalled();
  });

  it("the footer stays outside the scrolling body", async () => {
    await open();
    const saveBtn = save();
    const body = screen.getByRole("radiogroup", { name: /how this message is written/i }).closest(".overflow-y-auto");
    expect(body).toBeTruthy();
    expect(body!.contains(saveBtn)).toBe(false);
  });
});


describe("review switch", () => {
  it("is off by default, says what on and off mean, and saves review_before_send only when switched on", async () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    const box = await screen.findByTestId("sop-review");
    const sw = within(box).getByRole("switch", { name: /review each message before it is sent/i });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(within(box).getByText(/AI messages are sent automatically/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^goal/i), { target: { value: "Ask for a call" } }); // the goal is required
    fireEvent.click(save());
    expect(JSON.stringify(onSave.mock.calls[0][0])).not.toMatch(/review_before_send/);
    fireEvent.click(sw);
    expect(within(box).getByText(/waits in Follow-ups to review/i)).toBeTruthy();
    expect(within(box).getByText(/skipped and marked, never sent/i)).toBeTruthy();
    fireEvent.click(save());
    expect(onSave.mock.calls[1][0][0]).toMatchObject({ mode: "ai_sop", review_before_send: true });
  });

  it("switching it off again removes the field, and going back to Write it myself drops it too", async () => {
    const onSave = vi.fn();
    render(<Harness initial={[{ delay: 1, message: "Own", mode: "ai_sop", ai_goal: "Ask", review_before_send: true }]} onSave={onSave} />);
    const sw = await screen.findByRole("switch", { name: /review each message/i });
    fireEvent.click(sw);
    fireEvent.click(save());
    expect(onSave.mock.calls[0][0]).toEqual([{ delay: 1, message: "Own", mode: "ai_sop", ai_goal: "Ask" }]);
    fireEvent.click(sw);
    fireEvent.click(selfCard());
    fireEvent.click(save());
    expect(onSave.mock.calls[1][0]).toEqual([{ delay: 1, message: "Own" }]);
  });
});

describe("preview notes", () => {
  const preview = async () => {
    render(<Harness />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    const box = await screen.findByTestId("sop-preview");
    fireEvent.click(await within(box).findByRole("button", { name: /jordan lee/i }));
    fireEvent.click(within(box).getByRole("button", { name: /preview for a lead/i }));
    return screen.findByTestId("sop-preview-result");
  };

  it("says what happened to the lead's About text and posts", async () => {
    expect(within(await preview()).getByText(/About text and recent posts were read from LinkedIn/i)).toBeTruthy();
  });
  it("says so when LinkedIn asked us to slow down", async () => {
    api.preview.mockResolvedValue({ ...PREVIEW_AI, extras: "rate_limited" });
    expect(within(await preview()).getByText(/asked us to slow down, so this was written without their About text and posts/i)).toBeTruthy();
  });
  it("explains a temporary failure: a real send tries again before using the fallback", async () => {
    api.preview.mockResolvedValue({ ...PREVIEW_AI, source: "fallback", reason: "model_error", detail: "The AI did not answer.", facts: [], would_retry: true, text: "Hi Jordan, template" });
    const r = await preview();
    expect(within(r).getByText(/would try again on the next cycles \(up to 3 times\)/i)).toBeTruthy();
    expect(within(r).queryByText(/The AI did not answer/)).toBeNull();
  });
});

describe("email follow-up modal", () => {
  const emailMsgs = () => [{ delay: 1, delay_hours: 0, subject: "Following up", message: "Hi {{first_name}}, my note" }, { delay: 3, subject: "Second", message: "Second email" }];
  const EmailHarness = ({ initial = emailMsgs(), onSave = vi.fn() }: { initial?: any[]; onSave?: any }) => (
    <MemoryRouter>
      <EmailFollowUpMessagesModal open onOpenChange={vi.fn()} initialMessages={initial} onSave={onSave} account={{ account_name: "Priya Shah" }} campaign={{ id: "camp-1", email_account_id: null }} emailAccounts={[]} />
    </MemoryRouter>
  );
  const emailAi = () => screen.getByRole("radio", { name: /pluto follow-ups/i });

  it("offers the same two choices with email wording, and a fallback subject", async () => {
    render(<EmailHarness />);
    expect(await screen.findByText(/every lead gets the subject and text below/i)).toBeTruthy();
    expect(screen.getByLabelText("Subject line")).toBeTruthy();
    fireEvent.click(emailAi());
    expect(await screen.findByText(/a different email for each lead/i)).toBeTruthy();
    expect(screen.getByLabelText("Fallback subject line")).toBeTruthy();
    expect(screen.getByTestId("sop-fallback-note").textContent).toMatch(/the fallback subject and message below are sent/i);
    expect(screen.getByText(/Review each email before it is sent/i)).toBeTruthy();
    expect(screen.getByText(/after they connect, written by ai/i)).toBeTruthy();
  });

  it("saves mode, goal, docs and review exactly like LinkedIn, leaves other emails alone, and drops them on Write it myself", async () => {
    const onSave = vi.fn();
    render(<EmailHarness onSave={onSave} />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    await screen.findByTestId("sop-docs");
    fireEvent.change(screen.getByLabelText(/^goal/i), { target: { value: "Ask for a reply" } });
    fireEvent.click(screen.getByRole("switch", { name: /review each email/i }));
    fireEvent.click(screen.getByRole("button", { name: /save sequence/i }));
    expect(onSave).toHaveBeenCalledWith([
      { delay: 1, delay_hours: 0, subject: "Following up", message: "Hi {{first_name}}, my note", mode: "ai_sop", ai_goal: "Ask for a reply", review_before_send: true },
      { delay: 3, subject: "Second", message: "Second email" },
    ]);
    fireEvent.click(screen.getByRole("radio", { name: /write it myself/i }));
    fireEvent.click(screen.getByRole("button", { name: /save sequence/i }));
    expect(onSave.mock.calls[1][0][0]).toEqual({ delay: 1, delay_hours: 0, subject: "Following up", message: "Hi {{first_name}}, my note" });
  });

  it("refuses to save an AI email without fallback text", async () => {
    const onSave = vi.fn();
    render(<EmailHarness initial={[{ delay: 1, subject: "S", message: "", mode: "ai_sop", ai_goal: "Ask for a call" }]} onSave={onSave} />);
    await screen.findByTestId("sop-docs");
    fireEvent.click(screen.getByRole("button", { name: /save sequence/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect((await screen.findAllByText(/write the fallback text for email 1/i)).length).toBeGreaterThan(0);
  });

  it("previews with channel email, the fallback subject, and shows the subject of the result", async () => {
    api.preview.mockResolvedValue({ ...PREVIEW_AI, subject: "A pipeline review for Northwind", fallback_subject: "Following up", text: "Hi Jordan,\n\nBody text" });
    render(<EmailHarness />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    const box = await screen.findByTestId("sop-preview");
    fireEvent.click(await within(box).findByRole("button", { name: /jordan lee/i }));
    fireEvent.click(within(box).getByRole("button", { name: /preview for a lead/i }));
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
    expect(api.preview).toHaveBeenCalledWith({ campaign_id: "camp-1", lead_id: "l1", step_index: 0, channel: "email", step: { message: "Hi {{first_name}}, my note", subject: "Following up" } });
    const result = await screen.findByTestId("sop-preview-result");
    expect(within(result).getByText("A pipeline review for Northwind")).toBeTruthy();
  });
});
