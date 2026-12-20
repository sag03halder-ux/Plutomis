// @vitest-environment jsdom
/**
 * The Goal of a follow-up written by AI is required, in the LinkedIn and the email editor: label, required marker, inline error, the Save button
 * blocked with a reason, a banner for campaigns that already have AI steps without one, and nothing asked of fixed-template steps.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
import { FollowUpChannels } from "../flow/FollowUpChannels";

const REQUIRED = "Add a goal so the AI knows what this follow-up should do.";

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
beforeEach(() => {
  api.sopDocs.mockResolvedValue([{ id: "d1", title: "Follow-up SOP", version: 1, updated_at: null }]);
  api.sampleLeads.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const li = (over: Partial<FollowUpMessage>[] = []): FollowUpMessage[] => [
  { delay: 1, delay_hours: 0, message: "Hi {{first_name}}, one", ...over[0] },
  { delay: 3, message: "Second message", ...over[1] },
];
function Linkedin({ initial = li(), onSave = vi.fn() }: { initial?: FollowUpMessage[]; onSave?: any }) {
  return (
    <MemoryRouter>
      <FollowUpMessagesModal open onOpenChange={vi.fn()} initialMessages={initial} onSave={onSave} account={{ account_name: "Priya Shah" }} campaignId="camp-1" />
    </MemoryRouter>
  );
}
function Email({ initial, onSave = vi.fn() }: { initial: any[]; onSave?: any }) {
  return (
    <MemoryRouter>
      <EmailFollowUpMessagesModal open onOpenChange={vi.fn()} initialMessages={initial} onSave={onSave} account={{ account_name: "Priya Shah" }} campaign={{ id: "camp-1", email_account_id: null }} emailAccounts={[]} />
    </MemoryRouter>
  );
}
const save = () => screen.getByRole("button", { name: /save follow-ups/i }) as HTMLButtonElement;
const goalField = () => screen.getByLabelText(/^goal/i) as HTMLInputElement;

describe("LinkedIn follow-up editor: the field is called Goal and is required", () => {
  it("is labelled Goal with a required marker, not 'What should this message do? (optional)'", async () => {
    render(<Linkedin />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    const f = goalField();
    expect(f.required).toBe(true);
    expect(f.getAttribute("aria-required")).toBe("true");
    expect(screen.queryByText(/optional/i)).toBeNull();
    expect(screen.queryByText(/what should this message do/i)).toBeNull();
  });
  it("blocks Save with a reason until the goal is filled, then saves the trimmed goal", async () => {
    const onSave = vi.fn();
    render(<Linkedin onSave={onSave} />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    expect(save().disabled).toBe(true);
    expect(screen.getByText(/add a goal to message 1 to save/i)).toBeTruthy();
    fireEvent.change(goalField(), { target: { value: "   " } });
    expect(save().disabled).toBe(true);
    fireEvent.change(goalField(), { target: { value: "  Ask if they saw my note  " } });
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    expect(onSave.mock.calls[0][0][0]).toMatchObject({ mode: "ai_sop", ai_goal: "Ask if they saw my note" });
  });
  it("shows the inline error once the person leaves the empty field", async () => {
    render(<Linkedin />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    expect(screen.queryByText(REQUIRED)).toBeNull();
    fireEvent.blur(goalField());
    const err = screen.getByText(REQUIRED);
    expect(err.getAttribute("role")).toBe("alert");
    expect(goalField().getAttribute("aria-invalid")).toBe("true");
    expect(goalField().getAttribute("aria-describedby") ?? "").toContain(err.id);
  });
  it("a fixed-template step needs no goal: saving works as before", async () => {
    const onSave = vi.fn();
    render(<Linkedin onSave={onSave} />);
    await screen.findByRole("radiogroup");
    expect(save().disabled).toBe(false);
    expect(screen.queryByText(/need.* a goal/i)).toBeNull();
    fireEvent.click(save());
    expect(onSave).toHaveBeenCalled();
  });
  it("every AI step needs its own goal, and the rail marks the ones that do", async () => {
    render(<Linkedin initial={li([{ mode: "ai_sop", ai_goal: "Ask for a call" }, { mode: "ai_sop" }])} />);
    await screen.findByTestId("sop-docs");
    expect(save().disabled).toBe(true);
    expect(screen.getByText(/add a goal to message 2 to save/i)).toBeTruthy();
    expect(screen.getAllByText("Needs a goal").length).toBe(1);
  });
  it("switching back to Write it myself drops the need for a goal", async () => {
    render(<Linkedin initial={li([{ mode: "ai_sop" }])} />);
    await screen.findByTestId("sop-docs");
    expect(save().disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /write it myself/i }));
    expect(save().disabled).toBe(false);
  });
  it("a goal over 300 characters cannot be typed", async () => {
    render(<Linkedin initial={li([{ mode: "ai_sop" }])} />);
    await screen.findByTestId("sop-docs");
    expect(goalField().maxLength).toBe(300);
  });
});

describe("a campaign that already has AI steps without a goal", () => {
  it("shows a banner with the count, says they keep sending, and shows the error straight away", async () => {
    render(<Linkedin initial={li([{ mode: "ai_sop" }, { mode: "ai_sop" }])} />);
    await screen.findByTestId("sop-docs");
    const banner = screen.getByTestId("goal-banner");
    expect(within(banner).getByText("2 steps need a goal")).toBeTruthy();
    expect(banner.textContent).toMatch(/keep sending as before/i);
    expect(screen.getByText(REQUIRED)).toBeTruthy();
  });
  it("says '1 step needs a goal' for one, and the banner goes away once it is fixed", async () => {
    render(<Linkedin initial={li([{ mode: "ai_sop" }])} />);
    await screen.findByTestId("sop-docs");
    expect(within(screen.getByTestId("goal-banner")).getByText("1 step needs a goal")).toBeTruthy();
    fireEvent.change(goalField(), { target: { value: "Offer a short call" } });
    expect(screen.queryByTestId("goal-banner")).toBeNull();
    expect(save().disabled).toBe(false);
  });
  it("the banner can take the person to the step", async () => {
    render(<Linkedin initial={li([{}, { mode: "ai_sop" }])} />);
    await screen.findByRole("radiogroup");
    fireEvent.click(within(screen.getByTestId("goal-banner")).getByRole("button", { name: /go to message 2/i }));
    expect(await screen.findByTestId("sop-docs")).toBeTruthy();
  });
  it("no banner for a campaign without AI steps, or with goals", async () => {
    render(<Linkedin initial={li([{ mode: "ai_sop", ai_goal: "x" }])} />);
    await screen.findByTestId("sop-docs");
    expect(screen.queryByTestId("goal-banner")).toBeNull();
  });
});

describe("email follow-up editor", () => {
  const emails = (over: any[] = []) => [{ delay: 1, subject: "Hi", message: "Body one", ...over[0] }, { delay: 3, subject: "Two", message: "Body two", ...over[1] }];
  const esave = () => screen.getByRole("button", { name: /save sequence/i }) as HTMLButtonElement;
  it("uses the same Goal field wording with the email noun, required", async () => {
    render(<Email initial={emails()} />);
    fireEvent.click(await screen.findByRole("radio", { name: /pluto follow-ups/i }));
    expect((screen.getByLabelText(/^goal/i) as HTMLInputElement).required).toBe(true);
    expect(screen.queryByText(/what should this email do/i)).toBeNull();
    expect(esave().disabled).toBe(true);
    expect(screen.getByText(/add a goal to email 1 to save/i)).toBeTruthy();
  });
  it("saves once the goal is filled; the banner counts older AI emails", async () => {
    const onSave = vi.fn();
    render(<Email initial={emails([{ mode: "ai_sop" }, { mode: "ai_sop", ai_goal: "ok" }])} onSave={onSave} />);
    await screen.findByTestId("sop-docs");
    expect(within(screen.getByTestId("goal-banner")).getByText("1 step needs a goal")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^goal/i), { target: { value: "Ask for a reply" } });
    fireEvent.click(esave());
    expect(onSave.mock.calls[0][0][0]).toMatchObject({ mode: "ai_sop", ai_goal: "Ask for a reply" });
  });
});

describe("the Follow-up card shows how many steps need a goal", () => {
  const props = { emailEnabled: true, emailAccountLabel: "a@b.co", onConfigureLinkedIn: vi.fn(), onConfigureEmail: vi.fn(), onToggleEmail: vi.fn() };
  it("on each channel, and nothing when all is well", () => {
    const { rerender } = render(
      <MemoryRouter>
        <FollowUpChannels {...props} linkedInMessages={[{ message: "a", mode: "ai_sop" }, { message: "b", mode: "ai_sop", ai_goal: "g" }, { message: "c", mode: "ai_sop" }]} emailMessages={[{ message: "e", mode: "ai_sop" }]} />
      </MemoryRouter>,
    );
    expect(within(screen.getByTestId("channel-linkedin")).getByText(/2 steps need a goal/i)).toBeTruthy();
    expect(within(screen.getByTestId("channel-email")).getByText(/1 step needs a goal/i)).toBeTruthy();
    rerender(
      <MemoryRouter>
        <FollowUpChannels {...props} linkedInMessages={[{ message: "a" }]} emailMessages={[{ message: "e", mode: "ai_sop", ai_goal: "g" }]} />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/need.* a goal/i)).toBeNull();
  });
});
