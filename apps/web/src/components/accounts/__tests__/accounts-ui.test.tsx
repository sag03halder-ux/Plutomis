// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { emailHealthy, emailProblems, emailRow, linkedInHealthy, linkedInMany, linkedInProblems, linkedInRow, profileActive, profileNone } from "../__fixtures__/accounts";

const api = vi.hoisted(() => ({
  listLinkedInAccounts: vi.fn(),
  listEmailAccounts: vi.fn(),
  generateLinkedInAuthLink: vi.fn(),
  generateReconnectLink: vi.fn(),
  disconnectLinkedInAccount: vi.fn(),
  getLinkedInAccountUsage: vi.fn(),
  updateLinkedInAccount: vi.fn(),
  refreshLinkedInAccount: vi.fn(),
  verifySalesNav: vi.fn(),
  refreshEmailAccount: vi.fn(),
  deleteEmailAccount: vi.fn(),
  updateEmailAccount: vi.fn(),
  connectEmailAccount: vi.fn(),
  testEmailConnection: vi.fn(),
  getLinkedInConnectResult: vi.fn(),
  dismissLinkedInConnectResult: vi.fn(),
}));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

import { AccountsPage } from "../AccountsPage";

/** Everything that changes something on the server. None of these may run without a deliberate click. */
const MUTATIONS = ["generateLinkedInAuthLink", "generateReconnectLink", "disconnectLinkedInAccount", "updateLinkedInAccount", "refreshLinkedInAccount", "verifySalesNav", "refreshEmailAccount", "deleteEmailAccount", "updateEmailAccount", "connectEmailAccount"] as const;
const expectNoMutation = () => {
  for (const m of MUTATIONS) expect(api[m], m).not.toHaveBeenCalled();
};

beforeAll(() => {
  // jsdom lacks these; Radix needs them.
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

function setup({ li = linkedInHealthy, em = emailHealthy, me = profileActive, route = "/accounts" }: { li?: unknown[]; em?: unknown[]; me?: unknown; route?: string } = {}) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => me }));
  api.listLinkedInAccounts.mockResolvedValue({ data: li, error: null });
  api.listEmailAccounts.mockResolvedValue({ data: em, error: null });
  api.getLinkedInConnectResult.mockResolvedValue({ data: { blocked: null }, error: null });
  api.dismissLinkedInConnectResult.mockResolvedValue({ data: { success: true }, error: null });
  api.generateReconnectLink.mockResolvedValue({ data: {}, error: null });
  api.updateLinkedInAccount.mockResolvedValue({ data: linkedInRow({ weekly_connection_limit: 50, weekly_message_limit: 50, weekly_inmail_limit: 50 }), error: null });
  api.updateEmailAccount.mockResolvedValue({ data: { account: emailRow() }, error: null });
  api.disconnectLinkedInAccount.mockResolvedValue({ data: { success: true, paused_campaigns_count: 2 }, error: null });
  api.getLinkedInAccountUsage.mockResolvedValue({ data: { campaigns: 3, active_campaigns: 2, lists: 1, leads: 40 }, error: null });
  api.refreshEmailAccount.mockResolvedValue({ data: { connected: true }, error: null });
  api.deleteEmailAccount.mockResolvedValue({ data: { success: true }, error: null });
  api.refreshLinkedInAccount.mockResolvedValue({ data: {}, error: null });
  api.verifySalesNav.mockResolvedValue({ data: { verified: false, source: "stored" }, error: null });
  const user = userEvent.setup();
  const seen = { search: "" };
  const Probe = () => {
    seen.search = useLocation().search;
    return null;
  };
  render(
    <MemoryRouter initialEntries={[route]}>
      <AccountsPage />
      <Probe />
    </MemoryRouter>,
  );
  return { user, seen };
}

beforeEach(() => {
  vi.clearAllMocks();
  try {
    localStorage.clear();
  } catch {
    /* fine */
  }
});
afterEach(() => cleanup());

const openSettings = async (user: ReturnType<typeof userEvent.setup>, name: RegExp | string = /^Settings$/) => {
  await user.click((await screen.findAllByRole("button", { name }))[0]!);
  return screen.findByRole("dialog");
};

describe("page states", () => {
  it("shows skeleton cards while loading, then the cards", async () => {
    setup();
    expect(screen.getByRole("status", { name: "Loading accounts" })).toBeTruthy();
    expect(await screen.findByText("Priya Raman")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Loading accounts" })).toBeNull();
  });

  it("says in one plain sentence what is connected and that it works", async () => {
    setup();
    expect(await screen.findByText("You have 2 LinkedIn accounts and 2 email accounts. Everything is working.")).toBeTruthy();
  });

  it("shows the LinkedIn empty state with a guide link by path", async () => {
    setup({ li: [], em: [] });
    expect(await screen.findByText("Connect your first LinkedIn account")).toBeTruthy();
    // one in the page header, one in the empty state: both go to the same guide
    const links = screen.getAllByRole("link", { name: /Connect LinkedIn safely/ });
    expect(links.length).toBeGreaterThanOrEqual(1);
    for (const l of links) expect(l.getAttribute("href")).toBe("/guides/connect-linkedin");
    expect(screen.queryByText(/never posts/i)).toBeNull();
  });

  it("shows the email empty state with its own guide link", async () => {
    setup({ li: [], em: [], route: "/accounts?tab=email" });
    expect(await screen.findByText("Connect your first mailbox")).toBeTruthy();
    const links = screen.getAllByRole("link", { name: /Connect your email/ });
    expect(links.length).toBeGreaterThanOrEqual(1);
    for (const l of links) expect(l.getAttribute("href")).toBe("/guides/connect-email");
  });

  it("an API failure shows the error state with a retry that loads again", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => profileActive }));
    api.listLinkedInAccounts.mockResolvedValue({ data: null, error: { message: "Server is down" } });
    api.listEmailAccounts.mockResolvedValue({ data: [], error: null });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("We could not load your LinkedIn accounts")).toBeTruthy();
    expect(screen.getByText("Server is down")).toBeTruthy();
    expect(screen.queryByText("Connect your first LinkedIn account")).toBeNull();
    expect(screen.getByText(/Some of your accounts could not be loaded/)).toBeTruthy();
    expect(screen.queryByTestId("seat-meter")).toBeNull();
    api.listLinkedInAccounts.mockResolvedValue({ data: linkedInHealthy, error: null });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Priya Raman")).toBeTruthy();
  });

  it("shows seats as unknown, not 0, when the subscription could not be loaded", async () => {
    setup({ me: { success: false } });
    await screen.findByText("Priya Raman");
    expect(screen.getByTestId("seat-meter").textContent).toContain("unknown");
    expect(screen.getByRole("alert").textContent).toContain("could not load your subscription");
  });

  it("keeps Connect off and offers the upgrade when there is no paid seat", async () => {
    setup({ li: [], em: [], me: profileNone });
    await screen.findByText("Connect your first LinkedIn account");
    expect((screen.getAllByRole("button", { name: /Upgrade to connect/ })[0] as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Activate your subscription to get started")).toBeTruthy();
  });
});

describe("the switch and the URL", () => {
  it("opens the Email side from ?tab=email and keeps /accounts on LinkedIn", async () => {
    setup({ route: "/accounts?tab=email" });
    expect(await screen.findByText("Priya at Northwind")).toBeTruthy();
    expect(screen.queryByText("Priya Raman")).toBeNull();
  });
  it("writes the tab to the URL when switched", async () => {
    const { user, seen } = setup();
    await screen.findByText("Priya Raman");
    await user.click(screen.getByRole("button", { name: /^Email/ }));
    expect(seen.search).toBe("?tab=email");
    expect(await screen.findByText("Priya at Northwind")).toBeTruthy();
  });
});

describe("cards", () => {
  it("show the status pill with its meaning, the weekly limits and last activity", async () => {
    setup();
    await screen.findByText("Priya Raman");
    expect(screen.getAllByText("Connected").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Plutomis can send from this account/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Weekly limits you set").length).toBe(2);
    expect(screen.getAllByText(/Last activity: 12 minutes ago/).length).toBe(1);
  });
  it("draw no usage bar for LinkedIn (the API returns none) and a real one for email", async () => {
    setup();
    await screen.findByText("Priya Raman");
    expect(screen.queryAllByRole("meter").filter((m) => m.getAttribute("aria-label") !== "Seats used")).toHaveLength(0);
    await userEvent.setup().click(screen.getByRole("button", { name: /^Email/ }));
    const meters = await screen.findAllByRole("meter", { name: "Sent today" });
    expect(meters.map((m) => m.getAttribute("aria-valuetext"))).toEqual(["12 of 50", "50 of 50"]);
    expect(screen.getByText("Daily limit reached")).toBeTruthy();
  });
  it("offer a compact list only above six accounts", async () => {
    setup({ li: linkedInHealthy });
    await screen.findByText("Priya Raman");
    expect(screen.queryByRole("button", { name: "List" })).toBeNull();
    cleanup();
    const { user } = setup({ li: linkedInMany });
    await screen.findAllByText("Priya Raman");
    await user.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByRole("list", { name: "LinkedIn accounts" }).tagName).toBe("UL");
    expect(screen.queryByText("Weekly limits you set")).toBeNull();
  });
});

describe("Needs you", () => {
  it("is absent when nothing is wrong", async () => {
    setup();
    await screen.findByText("Priya Raman");
    expect(screen.queryByRole("region", { name: /Needs you/ })).toBeNull();
  });
  it("lists each problem with one fix button and says what happened", async () => {
    setup({ li: linkedInProblems, em: emailProblems });
    const strip = await screen.findByRole("region", { name: /Needs you/ });
    expect(within(strip).getByText("LinkedIn asked you to sign in again")).toBeTruthy();
    expect(within(strip).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Sign in again for Amara Nwosu", "Reconnect for Jonas Becker", "Check connection for support@cobalt.example"]);
    expect(within(strip).getByText(/Authentication failed/)).toBeTruthy();
  });
  it("runs the fix only on the click, with our account id", async () => {
    const { user } = setup({ li: linkedInProblems });
    const strip = await screen.findByRole("region", { name: /Needs you/ });
    expectNoMutation();
    await user.click(within(strip).getByRole("button", { name: /Sign in again for Amara/ }));
    await waitFor(() => expect(api.generateReconnectLink).toHaveBeenCalledWith({ account_id: "li-3" }));
  });
  it("checks a failing mailbox through the existing refresh call", async () => {
    const { user } = setup({ li: [], em: emailProblems });
    await screen.findByRole("region", { name: /Needs you/ });
    await user.click(screen.getByRole("button", { name: /Check connection for support@cobalt/ }));
    await waitFor(() => expect(api.refreshEmailAccount).toHaveBeenCalledWith("em-3", "ws-1"));
  });
});

describe("guardrails: nothing changes without a deliberate click", () => {
  it("makes no mutating call on render, on the tab switch, on opening the menu, or on opening the modal", async () => {
    const { user } = setup({ li: linkedInProblems, em: emailProblems });
    await screen.findByText("Priya Raman");
    expectNoMutation();
    await user.click(screen.getByRole("button", { name: "More actions for Priya Raman" }));
    expect(await screen.findByRole("menuitem", { name: /Disconnect account/ })).toBeTruthy();
    expectNoMutation();
    await user.keyboard("{Escape}");
    await openSettings(user);
    for (const t of ["Pacing", "About", "Limits"]) await user.click(screen.getByRole("tab", { name: t }));
    expectNoMutation();
  });

  it("does not save when a preset is chosen or a slider moves; only Save changes does", async () => {
    const { user } = setup();
    await openSettings(user);
    await user.click(screen.getByRole("radio", { name: /Custom/ }));
    const thumb = screen.getByRole("slider", { name: /Connection requests, a week/ });
    thumb.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(thumb.getAttribute("aria-valuenow")).toBe("120");
    expect(api.updateLinkedInAccount).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: /Gentle/ }));
    expect(api.updateLinkedInAccount).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateLinkedInAccount).toHaveBeenCalledTimes(1));
  });

  it("disconnects only after the confirmation, with the Unipile id, and says which campaigns were paused", async () => {
    const { user } = setup({ li: linkedInProblems });
    await screen.findByText("Amara Nwosu");
    await user.click(screen.getByRole("button", { name: "More actions for Amara Nwosu" }));
    await user.click(await screen.findByRole("menuitem", { name: /Disconnect account/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/Campaigns that send from it are paused/)).toBeTruthy();
    // what is attached to it, and what connecting the same profile again does
    expect(await within(dialog).findByText(/Attached to it: 3 campaigns, 1 list and 40 leads/)).toBeTruthy();
    expect(within(dialog).getByText(/Connecting this same LinkedIn profile again in this workspace brings them back/)).toBeTruthy();
    expect(api.getLinkedInAccountUsage).toHaveBeenCalledWith("unipile-li-3");
    expect(api.disconnectLinkedInAccount).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.disconnectLinkedInAccount).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "More actions for Amara Nwosu" }));
    await user.click(await screen.findByRole("menuitem", { name: /Disconnect account/ }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect account" }));
    await waitFor(() => expect(api.disconnectLinkedInAccount).toHaveBeenCalledWith("unipile-li-3"));
    await waitFor(() => expect(screen.queryByText("Amara Nwosu")).toBeNull());
  });

  it("deletes a mailbox only after the confirmation", async () => {
    const { user } = setup({ li: [], em: emailHealthy, route: "/accounts?tab=email" });
    await screen.findByText("Sales at Lindqvist Studio");
    await user.click(screen.getByRole("button", { name: "More actions for Sales at Lindqvist Studio" }));
    await user.click(await screen.findByRole("menuitem", { name: /Disconnect account/ }));
    expect(api.deleteEmailAccount).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect account" }));
    await waitFor(() => expect(api.deleteEmailAccount).toHaveBeenCalledWith("em-2", "ws-1"));
  });
});

describe("LinkedIn settings modal", () => {
  it("opens on Limits with the preset the stored numbers match, and Save changes is disabled", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    expect((within(dialog).getByRole("radio", { name: /Balanced/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText("Within the range most accounts handle well")).toBeTruthy();
    expect(within(dialog).getByText("No changes yet")).toBeTruthy();
  });
  it("starts on Custom when the stored numbers match no preset", async () => {
    const { user } = setup();
    await screen.findByText("Tomas Lindqvist");
    const second = (await screen.findAllByRole("button", { name: /^Settings$/ }))[1]!;
    await user.click(second);
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByRole("radio", { name: /Custom/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).getByRole("slider", { name: /Messages, a week/ }).getAttribute("aria-valuenow")).toBe("150");
    expect(within(dialog).getByText("Higher than most accounts handle")).toBeTruthy();
  });
  it("saves a preset with the existing call: the three weekly limits and the stored delays", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Gentle/ }));
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(api.updateLinkedInAccount).toHaveBeenCalledWith({
        account_id: "unipile-li-1",
        weekly_connection_limit: 50,
        weekly_message_limit: 50,
        weekly_inmail_limit: 50,
        connection_min_delay: 10,
        connection_max_delay: 200,
        message_min_delay: 10,
        message_max_delay: 200,
        inmail_min_delay: 10,
        inmail_max_delay: 200,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("sends the stored delays, not the defaults, when only a limit changed", async () => {
    const r = setup({ li: [linkedInRow({ connection_min_delay: 30, connection_max_delay: 90 })] });
    const dialog = await openSettings(r.user);
    await r.user.click(within(dialog).getByRole("radio", { name: /Gentle/ }));
    await r.user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateLinkedInAccount).toHaveBeenCalled());
    expect(api.updateLinkedInAccount.mock.calls[api.updateLinkedInAccount.mock.calls.length - 1]![0]).toMatchObject({ connection_min_delay: 30, connection_max_delay: 90 });
  });
  it("asks for an extra confirmation before saving a limit above the safe range, and saves nothing until it is given", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Faster/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("raising connection requests from 100 to 150 a week");
    expect(api.updateLinkedInAccount).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Go back" }));
    expect(api.updateLinkedInAccount).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save higher limit" }));
    await waitFor(() => expect(api.updateLinkedInAccount).toHaveBeenCalledTimes(1));
    expect(api.updateLinkedInAccount.mock.calls[0]![0]).toMatchObject({ weekly_connection_limit: 150 });
  });
  it("does not ask the extra question when lowering a limit", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Gentle/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(api.updateLinkedInAccount).toHaveBeenCalled());
  });
  it("asks before discarding unsaved changes; Keep editing stays, Discard closes without saving", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Gentle/ }));
    await user.click(within(dialog).getByRole("button", { name: "Close settings" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Discard your changes?")).toBeTruthy();
    await user.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.updateLinkedInAccount).not.toHaveBeenCalled();
  });
  it("closes at once with no question when nothing changed", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("explains pacing in words, shows the per day estimate, and says the ranges are not applied yet", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("tab", { name: "Pacing" }));
    expect(within(dialog).getByText(/Waits a random 10 to 200 seconds between invitations/)).toBeTruthy();
    expect(within(dialog).getAllByText(/works out to about 14 a day/).length).toBe(3);
    expect(within(dialog).getByRole("note").textContent).toContain("does not read them when it sends yet");
    expect(within(dialog).getAllByRole("slider")).toHaveLength(6);
    expect(within(dialog).getByRole("slider", { name: "Connection requests: shortest wait, seconds" })).toBeTruthy();
  });
  it("shows About with the account id and a copy button, plus reconnect and disconnect", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("tab", { name: "About" }));
    expect(within(dialog).getByText("unipile-li-1")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Copy account id" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /Reconnect or add permissions/ })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /Disconnect account/ })).toBeTruthy();
    expect(api.generateReconnectLink).not.toHaveBeenCalled();
  });
});

describe("keyboard and screen reader behaviour of the modal", () => {
  it("is a labelled dialog whose tabs are a tablist with roving focus and arrow, Home and End keys", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    const tabs = within(dialog).getAllByRole("tab");
    expect(tabs.map((t) => [t.textContent, t.getAttribute("aria-selected"), t.getAttribute("tabindex")])).toEqual([["Limits", "true", "0"], ["Pacing", "false", "-1"], ["About", "false", "-1"]]);
    tabs[0]!.focus();
    await user.keyboard("{ArrowRight}");
    expect(within(dialog).getByRole("tab", { name: "Pacing" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(within(dialog).getByRole("tab", { name: "Pacing" }));
    await user.keyboard("{End}");
    expect(within(dialog).getByRole("tab", { name: "About" }).getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowRight}");
    expect(within(dialog).getByRole("tab", { name: "Limits" }).getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Home}");
    expect(within(dialog).getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(within(dialog).getByRole("tab", { name: "Limits" }).id);
  });
  it("gives every slider a name and a spoken value, and moves in steps from the keyboard", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Custom/ }));
    const thumb = within(dialog).getByRole("slider", { name: "InMails, a week" });
    expect(thumb.getAttribute("aria-valuetext")).toBe("100 a week");
    expect(thumb.getAttribute("aria-valuemin")).toBe("10");
    expect(thumb.getAttribute("aria-valuemax")).toBe("200");
    thumb.focus();
    await user.keyboard("{ArrowLeft}");
    expect(thumb.getAttribute("aria-valuenow")).toBe("90");
    await user.keyboard("{Home}");
    expect(thumb.getAttribute("aria-valuenow")).toBe("10");
    await user.keyboard("{End}");
    expect(thumb.getAttribute("aria-valuenow")).toBe("200");
  });
  it("presets are real radios in a labelled group, so arrows move between them", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    const group = within(dialog).getByRole("radiogroup", { name: "Weekly pace" });
    expect(within(group).getAllByRole("radio").map((r) => (r as HTMLInputElement).checked)).toEqual([false, true, false, false]);
  });
  it("announces the safety note politely and clamps a typed number to the allowed range", async () => {
    const { user } = setup();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Custom/ }));
    expect(within(dialog).getByRole("status").getAttribute("aria-live")).toBe("polite");
    const box = within(dialog).getByRole("spinbutton", { name: "Connection requests" }) as HTMLInputElement;
    await user.clear(box);
    await user.type(box, "999");
    await user.tab();
    expect(box.value).toBe("200");
    expect(within(dialog).getByText("Much higher than most accounts handle")).toBeTruthy();
  });
});

describe("email settings modal", () => {
  const emailPage = (em = emailHealthy) => setup({ li: [], em, route: "/accounts?tab=email" });

  it("keeps every old field: limit, status, warmup, sender, IMAP, and starts clean", async () => {
    const { user } = emailPage();
    const dialog = await openSettings(user);
    expect(within(dialog).getByRole("radiogroup", { name: "Daily pace" })).toBeTruthy();
    expect(within(dialog).getByRole("radio", { name: /On/ })).toBeTruthy();
    expect(within(dialog).getByRole("radio", { name: /Paused/ })).toBeTruthy();
    await user.click(within(dialog).getByRole("tab", { name: "Pacing" }));
    expect(within(dialog).getByRole("switch", { name: "Warmup" }).getAttribute("aria-checked")).toBe("true");
    await user.click(within(dialog).getByRole("tab", { name: "Sender" }));
    for (const label of ["Display name", "From email", "IMAP host", "Port"]) expect(within(dialog).getByLabelText(label)).toBeTruthy();
    expect(within(dialog).getByLabelText(/Use SSL\/TLS/)).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("saves with the existing payload and does nothing before the click", async () => {
    const { user } = emailPage();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Gentle/ }));
    expect(api.updateEmailAccount).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateEmailAccount).toHaveBeenCalledWith("em-1", { from_name: "Priya at Northwind", from_email: "priya@northwind.example", daily_limit: 25, warmup_enabled: true, status: "active" }));
  });
  it("sends IMAP only when a host was typed", async () => {
    const { user } = emailPage();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("tab", { name: "Sender" }));
    await user.click(within(dialog).getByText(/IMAP server \(optional\)/));
    await user.type(within(dialog).getByLabelText("IMAP host"), "imap.example.org");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateEmailAccount).toHaveBeenCalled());
    expect(api.updateEmailAccount.mock.calls[0]![1]).toMatchObject({ imap_host: "imap.example.org", imap_port: 993, imap_secure: true });
  });
  it("does not turn an errored mailbox into a paused one just by saving something else", async () => {
    const { user } = emailPage(emailProblems);
    const buttons = await screen.findAllByRole("button", { name: /^Settings$/ });
    await user.click(buttons[1]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Sender" }));
    await user.type(within(dialog).getByLabelText("Display name"), " 2");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateEmailAccount).toHaveBeenCalled());
    expect(api.updateEmailAccount.mock.calls[0]![1]).not.toHaveProperty("status");
  });
  it("holds Save while the from address is empty or not an address", async () => {
    const { user } = emailPage();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("tab", { name: "Sender" }));
    const from = within(dialog).getByLabelText("From email");
    await user.clear(from);
    await user.type(from, "nope");
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText(/Enter a full email address/)).toBeTruthy();
  });
  it("asks the extra question above 50 a day", async () => {
    const { user } = emailPage();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Faster/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("from 50 to 100");
    expect(api.updateEmailAccount).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Save higher limit" }));
    await waitFor(() => expect(api.updateEmailAccount).toHaveBeenCalledTimes(1));
  });
  it("asks before discarding", async () => {
    const { user } = emailPage();
    const dialog = await openSettings(user);
    await user.click(within(dialog).getByRole("radio", { name: /Gentle/ }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Discard your changes?")).toBeTruthy();
  });
});
