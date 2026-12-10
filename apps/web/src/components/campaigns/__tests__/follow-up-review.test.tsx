// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ reviews: vi.fn(), reviewCount: vi.fn(), approve: vi.fn(), useFallback: vi.fn(), skip: vi.fn() }));
vi.mock("@/lib/api/follow-ups-api", () => ({ followUpsApi: api }));

import { FollowUpReviewBar, FollowUpReviewButton, FollowUpReviewDialog } from "../FollowUpReviewDialog";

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

const item = (over: any = {}) => ({
  id: "r1", campaign_id: "c1", channel: "linkedin", step_index: 0, step_number: 1, lead: { id: "l1", name: "Jordan Lee", headline: "Head of Sales", company: "Northwind" },
  subject: null, text: "Hi Jordan, as Head of Sales at Northwind you may like a short call.", mode: "ai", fallback_subject: null, fallback_text: "Hi Jordan, template", original_text: null,
  facts: [{ source: "lead", quote: "Head of Sales at Northwind" }], docs: [{ id: "d1", title: "Follow-up SOP", version: 3 }], extras_status: "rate_limited", status: "pending_review", review_action: null,
  created_at: "2026-11-01T09:00:00Z", expires_at: "2026-11-04T09:00:00Z", reviewed_at: null, sent_at: null, ...over,
});
const emailItem = () => item({ id: "r2", channel: "email", subject: "A pipeline review for Northwind", text: "Hi Jordan,\n\nBody", lead: { id: "l2", name: "Sam Rivera", headline: "", company: "" }, extras_status: null });

beforeEach(() => {
  api.reviews.mockResolvedValue({ pending: [item(), emailItem()], resolved: [], count: 2 });
  api.reviewCount.mockResolvedValue(2);
  api.approve.mockImplementation(async (id: string, edit?: any) => ({ ...item({ id }), status: "ready", review_action: edit ? "edited" : "approved", reviewed_at: "2026-11-02T10:00:00Z", ...(edit ?? {}) }));
  api.useFallback.mockImplementation(async (id: string) => ({ ...item({ id }), status: "ready", review_action: "fallback", mode: "fallback", text: "Hi Jordan, template" }));
  api.skip.mockImplementation(async (id: string) => ({ ...item({ id }), status: "skipped", review_action: "skipped", reviewed_at: "2026-11-02T10:00:00Z" }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const open = async () => {
  render(<FollowUpReviewDialog campaignId="c1" open onOpenChange={vi.fn()} />);
  return screen.findByRole("list", { name: /waiting for review/i });
};
const card = (name: RegExp) => screen.getByRole("article", { name }) as HTMLElement;

describe("Follow-ups to review dialog", () => {
  it("lists each waiting follow-up with the lead, the step, the channel and the text", async () => {
    await open();
    const li = card(/jordan lee/i);
    expect(within(li).getByText("Head of Sales at Northwind")).toBeTruthy(); // the lead's headline and company
    expect(within(li).getByText("LinkedIn follow-up 1")).toBeTruthy();
    expect(within(li).getByText(/you may like a short call/)).toBeTruthy();
    const em = card(/sam rivera/i);
    expect(within(em).getByText("Email follow-up 1")).toBeTruthy();
    expect(within(em).getByText("A pipeline review for Northwind")).toBeTruthy();
    expect(within(li).getByText(/skipped automatically on .* if nobody reviews it/i)).toBeTruthy();
    expect(screen.getByText(/approve sends it at the next cycle/i)).toBeTruthy();
  });

  it("shows the facts it used, the SOP read and what happened to About and posts, behind a toggle", async () => {
    await open();
    const li = card(/jordan lee/i);
    expect(within(li).queryByTestId("review-facts")).toBeNull();
    fireEvent.click(within(li).getByRole("button", { name: /facts it used/i }));
    const facts = within(li).getByTestId("review-facts");
    expect(within(facts).getByText(/“Head of Sales at Northwind”/)).toBeTruthy();
    expect(within(facts).getByText("Lead's profile")).toBeTruthy();
    expect(within(facts).getByText(/SOP read: Follow-up SOP/)).toBeTruthy();
    expect(within(facts).getByText(/asked us to slow down/i)).toBeTruthy();
  });

  it("Approve calls the API and moves the item to the decided list", async () => {
    await open();
    fireEvent.click(within(card(/jordan lee/i)).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith("r1"));
    await waitFor(() => expect(screen.queryByRole("article", { name: /jordan lee/i })).toBeNull());
    const decided = screen.getByRole("region", { name: /decided in the last 30 days/i });
    expect(within(decided).getByText("Approved")).toBeTruthy();
    expect(within(decided).getByText(/it goes out at the next cycle/i)).toBeTruthy();
  });

  it("Edit then approve sends the edited text (and the subject of an email)", async () => {
    await open();
    const li = card(/jordan lee/i);
    fireEvent.click(within(li).getByRole("button", { name: /edit then approve/i }));
    fireEvent.change(within(li).getByRole("textbox", { name: "Message text" }), { target: { value: "Hi Jordan, my own words." } });
    fireEvent.click(within(li).getByRole("button", { name: /approve edited message/i }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith("r1", { text: "Hi Jordan, my own words." }));

    const em = card(/sam rivera/i);
    fireEvent.click(within(em).getByRole("button", { name: /edit then approve/i }));
    fireEvent.change(within(em).getByRole("textbox", { name: "Subject" }), { target: { value: "My subject" } });
    fireEvent.click(within(em).getByRole("button", { name: /approve edited email/i }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith("r2", { text: "Hi Jordan,\n\nBody", subject: "My subject" }));
  });

  it("cancelling an edit restores the text; an empty text cannot be approved", async () => {
    await open();
    const li = card(/jordan lee/i);
    fireEvent.click(within(li).getByRole("button", { name: /edit then approve/i }));
    const box = within(li).getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "   " } });
    expect((within(li).getByRole("button", { name: /approve edited message/i }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(li).getByRole("button", { name: /cancel edit/i }));
    expect(within(li).getByText(/you may like a short call/)).toBeTruthy();
    expect(api.approve).not.toHaveBeenCalled();
  });

  it("Use fallback instead and Skip call their endpoints and file the item as decided", async () => {
    await open();
    fireEvent.click(within(card(/jordan lee/i)).getByRole("button", { name: /use fallback instead/i }));
    await waitFor(() => expect(api.useFallback).toHaveBeenCalledWith("r1"));
    fireEvent.click(within(card(/sam rivera/i)).getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(api.skip).toHaveBeenCalledWith("r2"));
    const decided = await screen.findByRole("region", { name: /decided in the last 30 days/i });
    expect(within(decided).getByText("Fallback text chosen")).toBeTruthy();
    expect(within(decided).getByText("Skipped")).toBeTruthy();
    expect(within(decided).getByText(/nothing more is sent to this lead on this channel/i)).toBeTruthy();
  });

  it("explains a viewer's 403 and an already decided 409 on the card", async () => {
    api.approve.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 403 })).mockRejectedValueOnce(Object.assign(new Error("x"), { status: 409 }));
    await open();
    const li = card(/jordan lee/i);
    fireEvent.click(within(li).getByRole("button", { name: "Approve" }));
    expect((await within(li).findByRole("alert")).textContent).toMatch(/can view these follow-ups but not decide/i);
    fireEvent.click(within(li).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(li).getByRole("alert").textContent).toMatch(/already decided or has expired/i));
    expect(screen.getByRole("article", { name: /jordan lee/i })).toBeTruthy();
  });

  it("shows items that expired or were skipped, with the reason, and an empty state when nothing waits", async () => {
    api.reviews.mockResolvedValue({
      pending: [],
      resolved: [item({ id: "x1", status: "skipped", review_action: "expired", reviewed_at: "2026-11-03T09:00:00Z" }), item({ id: "x2", status: "ready", review_action: "approved", sent_at: "2026-11-02T12:00:00Z", reviewed_at: "2026-11-02T10:00:00Z" })],
      count: 0,
    });
    render(<FollowUpReviewDialog campaignId="c1" open onOpenChange={vi.fn()} />);
    expect(await screen.findByText("Nothing waits for review")).toBeTruthy();
    const decided = screen.getByRole("region", { name: /decided in the last 30 days/i });
    expect(within(decided).getByText("Skipped, not reviewed in time")).toBeTruthy();
    expect(within(decided).getByText(/nobody reviewed it within 3 days, so nothing was sent/i)).toBeTruthy();
    expect(within(decided).getByText(/^Sent /)).toBeTruthy();
  });

  it("offers a retry when the list cannot be loaded", async () => {
    api.reviews.mockRejectedValueOnce(new Error("down"));
    render(<FollowUpReviewDialog campaignId="c1" open onOpenChange={vi.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/could not load/i);
    fireEvent.click(within(alert).getByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("list", { name: /waiting for review/i })).toBeTruthy();
  });

  it("the footer (Close) stays outside the scrolling body", async () => {
    await open();
    const close = screen.getAllByRole("button", { name: "Close" }).find((b) => !b.getAttribute("aria-label")) as HTMLElement;
    const body = screen.getByRole("list", { name: /waiting for review/i }).closest(".overflow-y-auto");
    expect(body).toBeTruthy();
    expect(body!.contains(close)).toBe(false);
  });
});

describe("entry points", () => {
  it("the button shows the count, opens the dialog, and refreshes the count when it closes", async () => {
    render(<FollowUpReviewButton campaignId="c1" />);
    const btn = await screen.findByRole("button", { name: /follow-ups to review, 2 waiting/i });
    expect(within(btn).getByText("2")).toBeTruthy();
    api.reviewCount.mockResolvedValue(0);
    fireEvent.click(btn);
    expect(await screen.findByRole("list", { name: /waiting for review/i })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Close" }).find((b) => !b.getAttribute("aria-label"))!);
    await waitFor(() => expect(screen.getByRole("button", { name: "Follow-ups to review" })).toBeTruthy());
  });

  it("the campaign page bar appears only while something waits, and opens the list", async () => {
    render(<FollowUpReviewBar campaignId="c1" />);
    expect((await screen.findByTestId("follow-up-review-bar")).textContent).toMatch(/2 AI follow-ups wait for your review/);
    fireEvent.click(screen.getByRole("button", { name: /review them/i }));
    expect(await screen.findByRole("list", { name: /waiting for review/i })).toBeTruthy();
  });

  it("the bar shows nothing for a campaign with nothing waiting, or when the count cannot be read", async () => {
    api.reviewCount.mockResolvedValueOnce(0);
    const { container, rerender } = render(<FollowUpReviewBar campaignId="c1" />);
    await waitFor(() => expect(api.reviewCount).toHaveBeenCalled());
    expect(container.textContent).toBe("");
    api.reviewCount.mockRejectedValue(new Error("down"));
    rerender(<FollowUpReviewBar campaignId="c2" />);
    await waitFor(() => expect(api.reviewCount).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });

  it("without a campaign id there is no button", () => {
    const { container } = render(<FollowUpReviewButton />);
    expect(container.textContent).toBe("");
  });
});
