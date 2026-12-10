// @vitest-environment jsdom
/**
 * The AI helpers of the email reply box. The rule proved here: Suggest and "Write with AI" only put text in the editor; the only path that sends is the
 * Send button, and the API for sending is never called by them. Errors show a clear message and leave the typed text alone.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const api = vi.hoisted(() => ({ aiSuggestions: vi.fn(), aiReply: vi.fn(), saveDraft: vi.fn(), deleteDraft: vi.fn() }));
const toasts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/email-inbox-api", () => ({ emailInboxApi: api }));
vi.mock("@/hooks/useEmailInbox", () => ({ apiMessage: (e: any) => (e instanceof Error ? e.message : "Something went wrong") }));
vi.mock("@/components/attachments/AttachFiles", () => ({ AttachFiles: () => null }));
vi.mock("sonner", () => ({ toast: (...a: any[]) => toasts(...a) }));

import { Composer } from "./Composer";

beforeAll(() => {
  // Radix popovers and the textarea resize read these in jsdom
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  (window.HTMLElement.prototype as any).scrollIntoView = () => {};
  (window.HTMLElement.prototype as any).hasPointerCapture = () => false;
  (window.HTMLElement.prototype as any).releasePointerCapture = () => {};
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const accounts = [{ id: "a1", email_address: "box@mine.test", can_send: true, mine: true, shared: false }] as any;
const mount = (over: Record<string, unknown> = {}) => {
  const onSend = vi.fn();
  render(<Composer mode="reply" accounts={accounts} threadId="t1" threadAccountId="a1" seed={{ to: "pat@them.test" }} onSend={onSend} onDiscard={() => {}} {...over} />);
  return { onSend };
};
const box = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
const SUGGESTIONS = { ai: true, sent: false, subject: "Re: Pilot", dropped: 0, suggestions: [
  { id: "s1", label: "Short", text: "Hi Pat, Tuesday works for me." },
  { id: "s2", label: "Warm", text: "Hi Pat, lovely to hear from you." },
  { id: "s3", label: "Question", text: "Hi Pat, which team would use this?" },
] };

describe("email reply box AI helpers", () => {
  it("Suggest shows three chips; picking one fills the editor and sends nothing", async () => {
    api.aiSuggestions.mockResolvedValue(SUGGESTIONS);
    const user = userEvent.setup();
    const { onSend } = mount();
    await user.click(screen.getByRole("button", { name: /Suggest/ }));
    const chips = await screen.findByTestId("email-ai-suggestions");
    expect(within(chips).getByText(/AI drafts, not sent/)).toBeTruthy();
    expect(within(chips).getAllByRole("button").filter((b) => /Hi Pat/.test(b.textContent ?? ""))).toHaveLength(3);
    await user.click(within(chips).getByText("Hi Pat, lovely to hear from you."));
    expect(box().value).toBe("Hi Pat, lovely to hear from you.");
    expect(screen.queryByTestId("email-ai-suggestions")).toBeNull();
    expect(screen.getByTestId("email-ai-note").textContent).toMatch(/Written by AI/);
    expect(onSend).not.toHaveBeenCalled();
    expect(api.aiSuggestions).toHaveBeenCalledWith("t1");
  });

  it("replacing typed text offers Undo, and Undo brings it back", async () => {
    api.aiSuggestions.mockResolvedValue(SUGGESTIONS);
    const user = userEvent.setup();
    mount();
    await user.type(box(), "my own words");
    await user.click(screen.getByRole("button", { name: /Suggest/ }));
    await user.click(await screen.findByText("Hi Pat, Tuesday works for me."));
    expect(box().value).toBe("Hi Pat, Tuesday works for me.");
    const [msg, opts] = toasts.mock.calls[0]!;
    expect(msg).toMatch(/replaced your text/);
    opts.action.onClick();
    await waitFor(() => expect(box().value).toBe("my own words"));
  });

  it("Write with AI sends the instruction, fills the editor, and can be written again; nothing is sent", async () => {
    api.aiReply.mockResolvedValueOnce({ ai: true, sent: false, subject: "Re: Pilot", instruction: "Propose Tuesday", draft: { text: "Hi Pat, how about Tuesday at 10:00?" } });
    api.aiReply.mockResolvedValueOnce({ ai: true, sent: false, subject: "Re: Pilot", instruction: "Propose Tuesday", draft: { text: "Hi Pat, could we speak on Tuesday morning?" } });
    const user = userEvent.setup();
    const { onSend } = mount();
    await user.click(screen.getByRole("button", { name: /Write with AI/ }));
    await user.click(await screen.findByRole("button", { name: "Propose Tuesday" }));
    expect((screen.getByLabelText("Instruction for the AI") as HTMLTextAreaElement).value).toBe("Propose Tuesday");
    await user.click(screen.getByRole("button", { name: "Write reply" }));
    await waitFor(() => expect(box().value).toBe("Hi Pat, how about Tuesday at 10:00?"));
    expect(api.aiReply).toHaveBeenCalledWith("t1", "Propose Tuesday");
    // regenerate
    await user.click(screen.getByRole("button", { name: /Rewrite with AI/ }));
    expect((screen.getByLabelText("Instruction for the AI") as HTMLTextAreaElement).value).toBe("Propose Tuesday");
    await user.click(screen.getByRole("button", { name: "Write it again" }));
    await waitFor(() => expect(box().value).toBe("Hi Pat, could we speak on Tuesday morning?"));
    expect(api.aiReply).toHaveBeenCalledTimes(2);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("a blocked or failed generation shows the server's message and leaves the typed text alone", async () => {
    api.aiSuggestions.mockRejectedValue(new Error("Your workspace has used all of its AI credits. An owner or admin can add credits in Settings > Usage and credits."));
    const user = userEvent.setup();
    mount();
    await user.type(box(), "keep me");
    await user.click(screen.getByRole("button", { name: /Suggest/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/used all of its AI credits/);
    expect(box().value).toBe("keep me");
    expect(toasts).not.toHaveBeenCalled();
  });

  it("the instruction is limited to 300 characters", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole("button", { name: /Write with AI/ }));
    const input = (await screen.findByLabelText("Instruction for the AI")) as HTMLTextAreaElement;
    await user.click(input);
    await user.paste("x".repeat(400));
    expect(input.value.length).toBe(300);
  });

  it("a new message (compose) has no AI helpers", () => {
    mount({ mode: "compose", threadId: undefined });
    expect(screen.queryByRole("button", { name: /Suggest/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Write with AI/ })).toBeNull();
  });
});
