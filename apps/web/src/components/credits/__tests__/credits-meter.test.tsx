// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { summaryFixture } from "./fixtures";

const h = vi.hoisted(() => ({ api: { summary: vi.fn() } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/lib/api/ai-credits-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/ai-credits-api")>()), aiCreditsApi: h.api }));

import { CreditsMeter, creditsLabel, creditsTitle } from "../CreditsMeter";
import { CreditsChip } from "../CreditsChip";
import { isCreditsExhausted } from "@/lib/api/ai-credits-api";
import { ApiError } from "@/lib/api/http";

beforeEach(() => { h.api.summary.mockReset(); h.api.summary.mockResolvedValue(summaryFixture()); });
afterEach(cleanup);
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);

describe("CreditsMeter, the chip", () => {
  it("renders NOTHING while loading, on an error, and when credits are not enforced (off or shadow)", async () => {
    h.api.summary.mockReturnValue(new Promise(() => {}));
    const a = wrap(<CreditsMeter />);
    expect(a.container).toBeEmptyDOMElement();
    a.unmount();
    h.api.summary.mockRejectedValue(new Error("boom"));
    const b = wrap(<CreditsMeter />);
    await waitFor(() => expect(h.api.summary).toHaveBeenCalledTimes(2));
    expect(b.container).toBeEmptyDOMElement();
    b.unmount();
    h.api.summary.mockResolvedValue({ enabled: false, can_buy: false, purchase_enabled: false });
    const c = wrap(<><CreditsMeter /><CreditsMeter variant="block" /></>);
    await waitFor(() => expect(h.api.summary).toHaveBeenCalledTimes(3));
    expect(c.container).toBeEmptyDOMElement();
  });

  it("shows the balance with thousands separators, links to Usage and credits, and carries the allowance and reset date in its title", async () => {
    wrap(<CreditsMeter />);
    const chip = await screen.findByTestId("credits-chip");
    expect(chip).toHaveTextContent("4,210 credits left");
    expect(chip).toHaveAttribute("href", "/settings?tab=usage");
    expect(chip).toHaveAttribute("data-state", "ok");
    expect(chip.title).toContain("Monthly credits: 5,600");
    expect(chip.title).toContain("Resets Dec 2");
    expect(chip.className).toMatch(/text-muted-foreground/);
  });

  it("is amber when low and red when exhausted, and says No credits left instead of 0", async () => {
    h.api.summary.mockResolvedValue(summaryFixture({ state: "low", remaining: 900 }));
    const a = wrap(<CreditsMeter />);
    const low = await screen.findByTestId("credits-chip");
    expect(low).toHaveTextContent("900 credits left");
    expect(low.className).toMatch(/text-amber-700/);
    a.unmount();
    h.api.summary.mockResolvedValue(summaryFixture({ state: "exhausted", remaining: 0 }));
    wrap(<CreditsMeter />);
    const out = await screen.findByTestId("credits-chip");
    expect(out).toHaveTextContent("No credits left");
    expect(out.className).toMatch(/text-destructive/);
    expect(out).toHaveAttribute("data-state", "exhausted");
  });

  it("says Unlimited credits for an account with no limit (it used to render nothing)", async () => {
    h.api.summary.mockResolvedValue(summaryFixture({ unlimited: true, remaining: null, allowance: 0 }));
    wrap(<CreditsMeter />);
    const chip = await screen.findByTestId("credits-chip");
    expect(chip).toHaveTextContent("Unlimited credits");
    expect(chip).toHaveAttribute("data-state", "unlimited");
  });

  it("a trial says Trial credits and Trial ends; compact keeps the number and hides the words only on a phone", async () => {
    h.api.summary.mockResolvedValue(summaryFixture({ on_trial: true, allowance: 500, remaining: 412 }));
    wrap(<CreditsMeter compact />);
    const chip = await screen.findByTestId("credits-chip");
    expect(chip.title).toContain("Trial credits: 500");
    expect(chip.title).toContain("Trial ends Dec 2");
    expect(chip).toHaveTextContent("412 credits left");
    expect(chip.querySelector("span.sm\\:hidden")?.textContent).toBe("412"); // a phone: the number only
    expect(chip.querySelector("span.hidden")?.textContent).toBe("412 credits left"); // sm and up: the words
  });

  it("compact on a phone: the number, 0 when used up, and nothing when unlimited (so the header never overflows); full words from sm up", async () => {
    h.api.summary.mockResolvedValue(summaryFixture({ state: "exhausted", remaining: 0 }));
    const a = wrap(<CreditsMeter compact />);
    const out = await screen.findByTestId("credits-chip");
    expect(out.querySelector("span.sm\\:hidden")?.textContent).toBe("0");
    expect(out.querySelector("span.hidden")?.textContent).toBe("No credits left");
    a.unmount();
    h.api.summary.mockResolvedValue(summaryFixture({ unlimited: true, remaining: null, allowance: 0 }));
    wrap(<CreditsMeter compact />);
    const un = await screen.findByTestId("credits-chip");
    expect(un.className).toMatch(/\bhidden\b.*sm:inline-flex/); // unlimited: not shown on a phone at all (the width goes to the other header buttons)
    expect(un.querySelector("span.hidden")?.textContent).toBe("Unlimited credits");
  });

  it("CreditsChip is the same component (existing test ids and links keep working)", async () => {
    wrap(<CreditsChip className="x" />);
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("4,210 credits left");
  });

  it("no em dashes in any label", () => {
    const all = [summaryFixture(), summaryFixture({ state: "low" }), summaryFixture({ state: "exhausted", remaining: 0 }), summaryFixture({ unlimited: true, remaining: null })].map((s) => creditsLabel(s) + creditsTitle(s)).join(" ");
    expect(all).not.toMatch(/—|–/);
  });
});

describe("CreditsMeter, the block", () => {
  it("shows the balance, the share bar, the allowance and the reset date, and links to Usage and credits", async () => {
    wrap(<CreditsMeter variant="block" />);
    expect(await screen.findByTestId("credits-block-balance")).toHaveTextContent("4,210 credits left");
    const block = screen.getByTestId("credits-block");
    expect(block).toHaveTextContent("Monthly credits: 5,600");
    expect(block).toHaveTextContent("Resets Dec 2");
    expect(screen.getByRole("progressbar", { name: /credits left/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Usage and credits" })).toHaveAttribute("href", "/settings?tab=usage");
  });

  it("exhausted: red, says AI features are paused until the reset, offers Add credits to an owner and nothing to buy to a member", async () => {
    h.api.summary.mockResolvedValue(summaryFixture({ state: "exhausted", remaining: 0 }));
    const a = wrap(<CreditsMeter variant="block" />);
    const block = await screen.findByTestId("credits-block");
    expect(block).toHaveAttribute("data-state", "exhausted");
    expect(block).toHaveTextContent("AI features are paused until your credits reset on Dec 2");
    expect(screen.getByRole("link", { name: "Add credits" })).toBeInTheDocument();
    a.unmount();
    h.api.summary.mockResolvedValue(summaryFixture({ state: "exhausted", remaining: 0, can_buy: false }));
    wrap(<CreditsMeter variant="block" />);
    expect(await screen.findByTestId("credits-block")).toHaveTextContent("An owner or admin can add more");
    expect(screen.queryByRole("link", { name: "Add credits" })).toBeNull();
  });

  it("unlimited has no bar and no allowance", async () => {
    h.api.summary.mockResolvedValue(summaryFixture({ unlimited: true, remaining: null, allowance: 0 }));
    wrap(<CreditsMeter variant="block" />);
    expect(await screen.findByTestId("credits-block-balance")).toHaveTextContent("Unlimited");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByTestId("credits-block")).toHaveTextContent("no AI credit limit");
  });
});

describe("isCreditsExhausted", () => {
  it("is true only for the credits code, never for another 402", () => {
    expect(isCreditsExhausted(new ApiError("x", 402, "ai_credits_exhausted"))).toBe(true);
    expect(isCreditsExhausted(new ApiError("Your meeting minutes are used up", 402, "minutes_cap_reached"))).toBe(false);
    expect(isCreditsExhausted(new ApiError("payment failed", 402, null))).toBe(false);
    expect(isCreditsExhausted(new Error("x"))).toBe(false);
    expect(isCreditsExhausted(null)).toBe(false);
  });
});
