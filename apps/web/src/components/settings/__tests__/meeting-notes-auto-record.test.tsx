// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarStatus } from "@/lib/api/meeting-notes-api";

const h = vi.hoisted(() => ({
  settings: {} as any,
  calendar: "ok" as string,
  save: vi.fn(),
  can: true,
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/useWorkspaceMembers", () => ({ useWorkspaceMembers: () => ({ data: [{ user_id: "u1", role: "owner" }] }) }));
vi.mock("@/hooks/useMeetingNotes", () => ({
  useMeetingNotesSettings: () => ({ isPending: false, isError: false, data: h.settings, refetch: vi.fn() }),
  useMeetingNotesCalendarStatus: (enabled: boolean) => ({ data: enabled ? { calendar_status: h.calendar as CalendarStatus } : undefined }),
  useMeetingNoteDevices: () => ({ isPending: false, isError: false, data: [], refetch: vi.fn() }),
  useRevokeDevice: () => ({ mutateAsync: vi.fn() }),
  useSaveSettings: () => ({ mutate: h.save, isPending: false }),
}));
vi.mock("@/lib/api/meeting-notes-api", async (orig) => {
  const real = await orig<typeof import("@/lib/api/meeting-notes-api")>();
  return { ...real, meetingNotesApi: { ...real.meetingNotesApi, startPairing: vi.fn() } };
});

import { MeetingNotesSettings } from "../MeetingNotesSettings";

const settings = (over: any = {}, can = true) => ({
  settings: { monthly_minutes_cap: 600, retention_days: 365, allow_other_recordings: false, allow_auto_record: false, actions: { task: "suggest", followup_message: "suggest", quotation: "off", next_meeting: "suggest", crm_update: "suggest", sop_update: "off", knowledge_item: "off", memory: "off" }, ...over },
  usage: { period: "2026-11", used_minutes: 10, cap_minutes: 600, retention_days: 365 },
  consent_notice: "", disclosure: { version: "x", title: "t", points: [], accept_label: "a" }, consent: { version: "x", accepted: true }, max_upload_mb: 24, can_manage: can,
});
const mount = () => render(<QueryClientProvider client={new QueryClient()}><MeetingNotesSettings /></QueryClientProvider>);

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, headers: new Headers() }) as unknown as typeof fetch;
});
beforeEach(() => { h.settings = settings(); h.calendar = "ok"; vi.clearAllMocks(); });
afterEach(cleanup);

describe("Settings, Meeting notes: record Google Meet calls from my calendar automatically", () => {
  it("is OFF by default and explains consent, the banner and the window in plain words", () => {
    mount();
    const sw = screen.getByRole("switch", { name: /Record Google Meet calls from my calendar automatically/ });
    expect(sw).toHaveAttribute("aria-checked", "false");
    const block = screen.getByTestId("auto-record");
    expect(block).toHaveTextContent(/Off by default/);
    expect(block).toHaveTextContent(/each person can choose, in the extension on their own browser/);
    expect(block).toHaveTextContent(/red banner with a Stop button/);
    expect(block).toHaveTextContent(/2 minutes before the start to 15 minutes after the end/);
    expect(block).toHaveTextContent(/Everyone must still be told/);
    expect(block.textContent).not.toMatch(/\u2014/);
    expect(screen.queryByTestId("calendar-reconnect")).toBeNull();
  });

  it("an admin switches it on and saves; the request carries allow_auto_record", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole("switch", { name: /Record Google Meet calls from my calendar automatically/ }));
    // the page has a Save button for the limits and one for the next actions: the limits one is the one that became enabled
    const save = screen.getAllByRole("button", { name: "Save" }).find((b) => !(b as HTMLButtonElement).disabled)!;
    await user.click(save);
    expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ allow_auto_record: true, allow_other_recordings: false }));
  });

  it("someone who cannot manage sees the switch but cannot change it", () => {
    h.settings = settings({ allow_auto_record: true }, false);
    mount();
    expect(screen.getByRole("switch", { name: /Record Google Meet calls/ })).toBeDisabled();
    expect(screen.getByRole("switch", { name: /Record Google Meet calls/ })).toHaveAttribute("aria-checked", "true");
  });

  for (const status of ["no_event_access", "needs_reconnect"]) {
    it(`when the switch is on and the calendar status is ${status}: "Reconnect Google Calendar to let Plutomis see your meetings"`, () => {
      h.settings = settings({ allow_auto_record: true });
      h.calendar = status;
      mount();
      const alert = screen.getByTestId("calendar-reconnect");
      expect(within(alert).getByText("Reconnect Google Calendar to let Plutomis see your meetings")).toBeInTheDocument();
      expect(alert.textContent).not.toMatch(/\u2014/);
    });
  }

  it("not connected and connected are said plainly; nothing is asked of Google while the switch is off", async () => {
    h.settings = settings({ allow_auto_record: true });
    h.calendar = "not_connected";
    const { unmount } = mount();
    expect(screen.getByTestId("calendar-not-connected")).toHaveTextContent(/Connect it in the Calendar tab/);
    unmount();
    h.calendar = "ok";
    mount();
    await waitFor(() => expect(screen.getByTestId("calendar-ok")).toBeInTheDocument());
    cleanup();
    h.settings = settings({ allow_auto_record: false });
    h.calendar = "no_event_access";
    mount();
    expect(screen.queryByTestId("calendar-reconnect")).toBeNull();
  });
});
