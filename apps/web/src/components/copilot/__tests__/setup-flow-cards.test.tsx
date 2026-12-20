// @vitest-environment jsdom
/**
 * The cards of the campaign setup flow: the quiet lines and their grouping, the question card (options, suggested option, keyboard, Something else,
 * answered state), the goal on the confirm card, the plan overview, and the way a failed step is drawn.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { QuestionBlock, QuietGroup } from "../cards/SetupFlowCards";
import { ToolItem, groupItems, type ToolEnv } from "../chat-items";
import { ConfirmCard } from "@/components/agent/cards/ActionCards";
import { PlanCard } from "../PlanCard";
import { answerText, type Item } from "../useCopilotChat";
import type { ConfirmCardData, UiBlock } from "@/lib/api/agent-api";
import type { Plan } from "@/lib/api/copilot-api";

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws1" }) }));
afterEach(cleanup);

type Q = Extract<UiBlock, { kind: "question" }>;
const question = (over: Partial<Q> = {}): Q => ({
  kind: "question", id: "q-1", title: "Before I set this up", intro: "I looked at your workspace.",
  questions: [
    { topic: "campaign", prompt: "Which campaign?", reason: "You have two drafts.", options: [
      { id: "c1", label: "Recruiters DE", detail: "Draft, 0 leads, audience: Heads of Recruiting DE", recommended: true, kind: "existing" },
      { id: "c2", label: "Founders EU", detail: "Running, 40 leads", kind: "existing" },
      { id: "__new__", label: "Create a new campaign", detail: "A new draft. Nothing is sent until you press Start.", kind: "new" },
    ] },
    { topic: "lead_sheet", prompt: "Which lead sheet should it contact?", options: [
      { id: "s1", label: "Heads of Recruiting DE", detail: "120 leads", meta: ["Daily ICP leads"], kind: "existing" },
      { id: "__icp__", label: "Build a new one from my ICP", kind: "new" },
    ] },
  ],
  ...over,
});
const env = (over: Partial<ToolEnv> = {}): ToolEnv => ({ busy: false, onAsk: vi.fn(), proposals: {}, onApply: vi.fn(), onDismiss: vi.fn(), actions: { state: () => undefined, onConfirm: vi.fn(), onDecline: vi.fn(), onUndo: vi.fn(), onRemember: vi.fn() }, answers: {}, onAnswer: vi.fn(), onPrefill: vi.fn(), ...over });

describe("quiet lines", () => {
  it("one line is plain muted text; more than two collapse behind a toggle that says how many", async () => {
    render(<QuietGroup lines={[{ text: "Checked your docs: none found" }]} />);
    expect(screen.getByText("Checked your docs: none found")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    render(<QuietGroup lines={[{ text: "A: 1" }, { text: "B: 2" }, { text: "C: 3" }, { text: "D: 4" }]} />);
    expect(screen.getByText("A: 1")).toBeTruthy();
    expect(screen.queryByText("D: 4")).toBeNull();
    const toggle = screen.getByRole("button", { name: /and 3 more checks/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle);
    expect(screen.getByText("D: 4")).toBeTruthy();
    expect(screen.getByRole("button", { name: /show fewer/i }).getAttribute("aria-expanded")).toBe("true");
  });
  it("consecutive quiet tool results are grouped into one; a card in between splits them; running and failed steps are never grouped", () => {
    const quiet = (id: string, text: string): Item => ({ kind: "tool", id, name: "list_docs", ui: { type: "block", data: { kind: "quiet", text } }, running: false, ok: true });
    const card: Item = { kind: "tool", id: "card", name: "list_campaigns", ui: { type: "block", data: { kind: "list", title: "Campaigns", entity: "campaign", items: [] } }, running: false, ok: true };
    const running: Item = { kind: "tool", id: "run", name: "list_docs", ui: null, running: true, ok: true };
    const failed: Item = { kind: "tool", id: "bad", name: "list_docs", ui: null, running: false, ok: false, error: "boom" };
    const grouped = groupItems([quiet("1", "a"), quiet("2", "b"), card, quiet("3", "c"), running, failed, { kind: "user", id: "u", text: "hi" }]);
    expect(grouped.map((g) => g.kind)).toEqual(["quiet_group", "tool", "quiet_group", "tool", "tool", "user"]);
    expect((grouped[0] as any).lines.map((l: any) => l.text)).toEqual(["a", "b"]);
  });
  it("a failed step says so and says why; a running step shows its label; a repeated call that drew nothing stays silent", () => {
    const base = { kind: "tool" as const, id: "t", name: "use_ai_for_follow_up", ui: null, running: false, ok: false };
    const { container, rerender } = render(<ToolItem item={{ ...base, error: "A follow-up written by AI needs a goal." }} env={env()} />);
    expect(container.textContent).toBe("That step did not work: A follow-up written by AI needs a goal.");
    rerender(<ToolItem item={{ ...base, error: undefined }} env={env()} />);
    expect(container.textContent).toBe("That step did not work.");
    rerender(<ToolItem item={{ ...base, running: true, ok: true }} env={env()} />);
    expect(container.textContent).toBe("Preparing an AI follow-up...");
    rerender(<ToolItem item={{ ...base, ok: true }} env={env()} />);
    expect(container.textContent).toBe("");
  });
});

describe("the question card", () => {
  const draw = (block: Q, over: Partial<React.ComponentProps<typeof QuestionBlock>> = {}) => render(<QuestionBlock block={block} onAsk={() => {}} busy={false} onAnswer={vi.fn()} {...over} />);

  it("shows every question with its options, the reason, counts and the Suggested and New tags, plus a Something else option, and a disabled Continue until each question has an answer", () => {
    draw(question());
    expect(screen.getByText("Which campaign?")).toBeTruthy();
    expect(screen.getByText("You have two drafts.")).toBeTruthy();
    expect(screen.getByText("Draft, 0 leads, audience: Heads of Recruiting DE")).toBeTruthy();
    expect(screen.getByText("Daily ICP leads")).toBeTruthy();
    expect(screen.getAllByText("Suggested")).toHaveLength(1);
    expect(screen.getAllByText("New")).toHaveLength(2);
    expect(screen.getAllByRole("radio", { name: /Something else/ })).toHaveLength(2);
    expect(screen.getAllByRole("radiogroup")).toHaveLength(2);
    // the suggested campaign is pre-selected; the lead sheet is not, so Continue waits
    expect(screen.getByRole("radio", { name: /Recruiters DE/ }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("sends the chosen ids (not labels) and nothing else", async () => {
    const onAnswer = vi.fn();
    draw(question(), { onAnswer });
    await userEvent.click(screen.getByRole("radio", { name: /Build a new one from my ICP/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onAnswer).toHaveBeenCalledWith("q-1", [{ topic: "campaign", id: "c1" }, { topic: "lead_sheet", id: "__icp__" }]);
  });
  it("Something else opens a box; Continue waits for words; the words go with the reserved id", async () => {
    const onAnswer = vi.fn();
    draw(question(), { onAnswer });
    await userEvent.click(within(screen.getAllByRole("radiogroup")[1]!).getByRole("radio", { name: /Heads of Recruiting DE/ }));
    await userEvent.click(within(screen.getAllByRole("radiogroup")[0]!).getByRole("radio", { name: /Something else/ }));
    const box = screen.getByRole("textbox", { name: "Your answer" }) as HTMLInputElement;
    expect(box.maxLength).toBe(200);
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(box, "the one for Portugal");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onAnswer).toHaveBeenCalledWith("q-1", [{ topic: "campaign", id: "__other__", other: "the one for Portugal" }, { topic: "lead_sheet", id: "s1" }]);
  });
  it("arrow keys move the choice inside a group and wrap around; only the chosen option is in the tab order", async () => {
    draw(question());
    const group = screen.getAllByRole("radiogroup")[0]!;
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1"]);
    radios[0]!.focus();
    fireEvent.keyDown(radios[0]!, { key: "ArrowDown" });
    expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(radios[1]);
    fireEvent.keyDown(radios[1]!, { key: "ArrowUp" });
    fireEvent.keyDown(radios[0]!, { key: "ArrowUp" });
    expect(radios[3]!.getAttribute("aria-checked")).toBe("true"); // wrapped to Something else
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "-1", "-1", "0"]);
  });
  it("while the chat is busy the options and Continue are disabled; an answer that was already given shows the answered state and no buttons", () => {
    const { unmount } = draw(question(), { busy: true });
    for (const r of screen.getAllByRole("radio")) expect((r as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    draw(question(), { answers: [{ topic: "campaign", id: "c1", label: "Recruiters DE" }, { topic: "lead_sheet", id: "__icp__", label: "Build a new one from my ICP" }] });
    expect(screen.getByTestId("question-answered")).toBeTruthy();
    expect(screen.getByText("Campaign: Recruiters DE")).toBeTruthy();
    expect(screen.getByText("Lead sheet: Build a new one from my ICP")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("markup in an option label is drawn as text, never as markup", () => {
    const html = renderToStaticMarkup(<QuestionBlock block={question({ questions: [{ topic: "campaign", prompt: "P", options: [{ id: "a", label: "<img src=x onerror=alert(1)>" }] }] })} onAsk={() => {}} busy={false} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
  it("the answer text the person sees as their own message is short and plain", () => {
    expect(answerText([{ topic: "campaign", id: "c1", label: "Recruiters DE" }, { topic: "follow_up_mode", id: "ai_sop", label: "Pluto follow-ups" }])).toBe("Campaign: Recruiters DE\nFollow-ups: Pluto follow-ups");
  });
  it("the card text has no em dash", () => {
    draw(question());
    expect(document.body.textContent).not.toMatch(/[–—]/);
  });
});

describe("the goal on the confirm card", () => {
  const data = (over: Partial<ConfirmCardData> = {}): ConfirmCardData => ({
    action_id: "a1", tool: "use_ai_for_follow_up", title: "Use AI for a follow-up: waiting for you", summary: 'Set follow-up 1 of "Recruiters DE" to Pluto follow-ups', details: [
      { label: "Campaign", value: "Recruiters DE" }, { label: "How it is written", value: "Pluto follow-ups. Goal: Thank them for connecting" }, { label: "Fallback text", value: "Thanks for connecting" },
    ], draft_text: null, confirm_label: "Use AI for this follow-up", destructive: false, reason: "Changing how a follow-up is written needs your confirmation.", editable_goal: "Thank them for connecting and ask a question", entity: null, open_url: null, expires_at: null, ...over,
  });
  const draw = (d: ConfirmCardData, onConfirm = vi.fn()) => render(<ConfirmCard data={d} busy={false} onConfirm={onConfirm} onDecline={() => {}} />);

  it("shows the goal in a labelled box, prefilled; confirming without a change sends no edit", async () => {
    const onConfirm = vi.fn();
    draw(data(), onConfirm);
    const box = screen.getByLabelText("Goal for this follow-up") as HTMLInputElement;
    expect(box.value).toBe("Thank them for connecting and ask a question");
    expect(box.maxLength).toBe(300);
    expect(screen.queryByText(/Goal: Thank them for connecting$/)).toBeNull(); // the goal is not repeated in the detail rows
    await userEvent.click(screen.getByRole("button", { name: "Use AI for this follow-up" }));
    expect(onConfirm).toHaveBeenCalledWith("a1", undefined);
  });
  it("an edited goal is sent trimmed; an emptied goal shows the error and blocks Confirm", async () => {
    const onConfirm = vi.fn();
    draw(data(), onConfirm);
    const box = screen.getByLabelText("Goal for this follow-up");
    await userEvent.clear(box);
    expect(screen.getByRole("alert").textContent).toBe("Add a goal so the AI knows what this follow-up should do.");
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect((screen.getByRole("button", { name: "Use AI for this follow-up" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(box, "  Ask for a short call this week ");
    await userEvent.click(screen.getByRole("button", { name: "Use AI for this follow-up" }));
    expect(onConfirm).toHaveBeenCalledWith("a1", { goal: "Ask for a short call this week" });
  });
  it("every other confirm card is unchanged: no goal box", () => {
    draw(data({ tool: "delete_task", editable_goal: null, confirm_label: "Delete" }));
    expect(screen.queryByLabelText("Goal for this follow-up")).toBeNull();
    expect(screen.getByText("How it is written")).toBeTruthy();
  });
});

describe("the plan card shows what it will create and change", () => {
  const wrap = (node: React.ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
  const plan = (): Plan => ({
    id: "p1", title: "Outreach for recruiters in Germany", summary: "A campaign using your existing lead sheet", status: "draft", risk: "medium", approval_mode: null, error: null, created_at: null, approved_at: null, started_at: null, finished_at: null, undone_at: null,
    counts: { total: 2, done: 0, failed: 0, approved: 0 }, can_undo: false, undone: false,
    steps: [
      { id: "s1", position: 1, kind: "create_campaign_draft", title: "Create the campaign draft", target: "Recruiters DE", risk: "low", needs_ack: false, acknowledged: false, status: "pending", error: null, open_url: null, undoable: false,
        preview: { creates: 'Campaign draft "Recruiters DE" (draft, not started)', changes: null, limits: [], will_not: ["Start the campaign"], details: [{ label: "Audience", value: "Heads of Recruiting DE (120 leads)" }, { label: "Senders", value: "Maya Sender" }, { label: "Follow-up 1", value: "Pluto follow-ups. Goal: Thank them for connecting" }, { label: "Check", value: "x" }] } },
      { id: "s2", position: 2, kind: "update_template", title: "Update the template", target: "Intro", risk: "low", needs_ack: false, acknowledged: false, status: "pending", error: null, open_url: null, undoable: false, preview: { creates: null, changes: "Change a message template", limits: [], will_not: [], details: [] } },
    ],
  } as unknown as Plan);
  it("an overview of what is created and changed, the audience, sender and the AI goal on the step, and Edit and Cancel while nothing has run", () => {
    const html = wrap(<PlanCard planId="p1" initial={plan()} onEdit={() => {}} />);
    expect(html).toContain("Plan to review");
    expect(html).toContain("Will be created");
    expect(html).toContain("Will be changed");
    expect(html).toContain("Audience:");
    expect(html).toContain("Heads of Recruiting DE (120 leads)");
    expect(html).toContain("Pluto follow-ups. Goal: Thank them for connecting");
    expect(html).not.toContain(">Check:"); // only the key details are shown without opening the step
    expect(html).toContain("Edit");
    expect(html).toContain("Cancel");
    expect(html).toContain("Nothing has run.");
  });
  it("without an onEdit handler there is no Edit button", () => {
    expect(wrap(<PlanCard planId="p1" initial={plan()} />)).not.toContain(">Edit<");
  });
});
