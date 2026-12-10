// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { PublicBooking, PublicMeetingType, PublicPage } from "@/lib/api/booking-public-api";
import { publicBookingApi, PublicApiError } from "@/lib/api/booking-public-api";
import { sampleSlots } from "@/lib/booking-sample-slots";
import PublicBookingPage from "@/pages/PublicBooking";
import { BookingPagePreview } from "../BookingPagePreview";
import { Confirmation } from "../Confirmation";
import { HostAvatar, HostCover, LogoChip } from "../HostMedia";
import { LayoutProvider } from "../layout";
import { TimeChooser } from "../TimeChooser";

beforeEach(() => {
  window.scrollTo = vi.fn() as never;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const page = (over: Partial<PublicPage["page"]> = {}): PublicPage["page"] => ({
  title: "Book time with Ana",
  intro: "Pick one.",
  accent: "primary",
  host_name: "Ana Silva",
  headline: "Founder at Halcyon",
  about: "I help teams ship.",
  cover_preset: "waves",
  photo_url: null,
  cover_url: null,
  logo_url: null,
  links: [],
  ...over,
});
const type = (key: string, over: Partial<PublicMeetingType> = {}): PublicMeetingType => ({ key, name: `Type ${key}`, description: `About ${key}`, duration_min: 30, location_kind: "meet", questions: [], link_only_url: null, ...over });

describe("BookingPagePreview", () => {
  it("draws the whole page with no network, a Preview ribbon and no query client", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("no network in a preview")));
    vi.stubGlobal("fetch", fetchSpy);
    render(<BookingPagePreview page={page()} meetingTypes={[type("a"), type("b")]} device="desktop" apiBase="https://api.example.com" />);
    expect(screen.getByRole("heading", { level: 1, name: "Ana Silva" })).toBeTruthy();
    expect(screen.getByText("Founder at Halcyon")).toBeTruthy();
    expect(screen.getByText("Preview")).toBeTruthy();
    // more than one type: cards first, then the chooser with made-up times
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Type a/ }));
    expect(await screen.findByRole("radiogroup", { name: /Times on/ })).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("lays out for the device it is given, whatever the real viewport is", () => {
    const { rerender } = render(<BookingPagePreview page={page()} meetingTypes={[type("a")]} device="phone" />);
    expect(screen.getByTestId("booking-preview").getAttribute("data-layout")).toBe("phone");
    rerender(<BookingPagePreview page={page()} meetingTypes={[type("a")]} device="desktop" />);
    expect(screen.getByTestId("booking-preview").getAttribute("data-layout")).toBe("desktop");
  });

  it("switches booking off: the confirm button is disabled and says so", async () => {
    const user = userEvent.setup();
    render(<BookingPagePreview page={page()} meetingTypes={[type("a")]} device="desktop" />);
    const times = await screen.findByRole("radiogroup", { name: /Times on/ });
    await user.click(within(times).getAllByRole("radio")[0]);
    await user.click(screen.getByRole("button", { name: /^Continue/ }));
    const confirm = await screen.findByRole("button", { name: "Confirm booking" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/preview, so nothing can be booked/i)).toBeTruthy();
  });

  it("shows a phone sticky bar only on a phone, and only once a time is picked", async () => {
    const user = userEvent.setup();
    render(<BookingPagePreview page={page()} meetingTypes={[type("a")]} device="phone" />);
    const times = await screen.findByRole("radiogroup", { name: /Times on/ });
    expect(screen.queryByTestId("sticky-bar")).toBeNull();
    await user.click(within(times).getAllByRole("radio")[1]);
    const bar = screen.getByTestId("sticky-bar");
    expect(within(bar).getByRole("button", { name: /Continue/ })).toBeTruthy();
  });
});

describe("host text is text, links are safe", () => {
  const hostile = {
    host_name: "<img src=x onerror=alert(1)> Ana",
    headline: "<script>alert('h')</script>CEO",
    about: "Hello <b>bold</b> <a href=\"javascript:alert(1)\">click</a>\n\nSecond paragraph",
    links: [
      { kind: "website", url: "javascript:alert(1)" },
      { kind: "website", url: "http://insecure.example.com" },
      { kind: "linkedin", url: "https://www.linkedin.com/in/ana" },
      { kind: "website", url: "https://halcyon.example.com" },
    ],
  } as Partial<PublicPage["page"]>;

  it("renders headline, name and about as plain text and creates no elements from them", () => {
    const { container } = render(<BookingPagePreview page={page(hostile)} meetingTypes={[type("a")]} device="desktop" />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText(/<script>alert\('h'\)<\/script>CEO/)).toBeTruthy();
    expect(screen.getByText(/Hello <b>bold<\/b>/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("<img src=x onerror=alert(1)> Ana");
  });

  it("shows only https links and every one opens safely", () => {
    render(<BookingPagePreview page={page(hostile)} meetingTypes={[type("a")]} device="desktop" />);
    const list = screen.getByRole("list", { name: "Links" });
    const anchors = within(list).getAllByRole("link") as HTMLAnchorElement[];
    expect(anchors.map((a) => a.getAttribute("href"))).toEqual(["https://www.linkedin.com/in/ana", "https://halcyon.example.com/"]);
    for (const a of anchors) {
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")?.split(" ").sort()).toEqual(["nofollow", "noopener", "noreferrer"]);
    }
  });

  it("host text on a meeting type card is text too", () => {
    const { container } = render(<BookingPagePreview page={page()} meetingTypes={[type("a", { name: "<u>Intro</u>", description: "<iframe src=//evil></iframe>" }), type("b")]} device="desktop" />);
    expect(container.querySelector("u")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("<u>Intro</u>")).toBeTruthy();
  });

  it("about opens in place with Read more", async () => {
    const long = "word ".repeat(120);
    render(<BookingPagePreview page={page({ about: long })} meetingTypes={[type("a")]} device="desktop" />);
    const more = screen.getByRole("button", { name: "Read more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("pictures", () => {
  it("prefixes the api base, has a size box and alt text, and falls back to initials when the photo fails", () => {
    const { container } = render(<HostAvatar name="Ana Silva" url="/api/v1/booking/public/page/ana/image/photo?v=2" apiBase="https://api.example.com" size={112} />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("https://api.example.com/api/v1/booking/public/page/ana/image/photo?v=2");
    expect(img.getAttribute("alt")).toBe("Ana Silva");
    expect(img.getAttribute("width")).toBe("512");
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    const fallback = screen.getByRole("img", { name: "Ana Silva" });
    expect(fallback.textContent).toBe("AS");
  });

  it("draws an initials avatar when there is no photo at all", () => {
    render(<HostAvatar name="Ana Silva" apiBase="" size={88} />);
    expect(screen.getByRole("img", { name: "Ana Silva" }).textContent).toBe("AS");
  });

  it("falls back to the generated cover for the chosen preset when the cover picture fails, and always has a fixed height", () => {
    const { container } = render(<HostCover url="/x?v=1" preset="rays" apiBase="https://a.example" height={220} />);
    expect((screen.getByTestId("host-cover") as HTMLElement).style.height).toBe("220px");
    const img = container.querySelector("img")!;
    expect(img.getAttribute("width")).toBe("1600");
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")!.getAttribute("data-cover")).toBe("rays");
  });

  it("draws every built-in cover, and waves when none is chosen", () => {
    for (const preset of ["waves", "grid", "dots", "blobs", "rays", "plain"] as const) {
      const { container, unmount } = render(<HostCover url={null} preset={preset} apiBase="" height={150} />);
      expect(container.querySelector("svg")!.getAttribute("data-cover")).toBe(preset);
      unmount();
    }
    const { container } = render(<HostCover url={null} preset={null} apiBase="" height={150} />);
    expect(container.querySelector("svg")!.getAttribute("data-cover")).toBe("waves");
  });

  it("leaves a logo out when it will not load", () => {
    const { container } = render(<LogoChip url="/logo?v=1" apiBase="https://a.example" label="Logo" />);
    expect(screen.getByTestId("logo-chip")).toBeTruthy();
    fireEvent.error(container.querySelector("img")!);
    expect(screen.queryByTestId("logo-chip")).toBeNull();
  });

  it("refuses an image url that is not an api path, https or a picked-file url", () => {
    const { container } = render(<HostAvatar name="Ana" url="javascript:alert(1)" apiBase="" size={88} />);
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("TimeChooser: calendar and times", () => {
  function setup() {
    const onSelect = vi.fn();
    const utils = render(
      <LayoutProvider value="desktop">
        <TimeChooser scope="t" tz="UTC" hour12={false} sample durationMin={30} onSelect={onSelect} loadRange={async () => ({ slots: [], degraded: false, linkOnlyUrl: null })} />
      </LayoutProvider>,
    );
    return { onSelect, ...utils };
  }
  const days = () => (screen.getByRole("grid").querySelectorAll("[data-date]") as NodeListOf<HTMLButtonElement>);

  it("is a labelled grid with one tab stop and arrow key navigation", async () => {
    setup();
    const grid = screen.getByRole("grid");
    expect(grid.getAttribute("aria-labelledby")).toBeTruthy();
    const stops = [...days()].filter((b) => b.tabIndex === 0);
    expect(stops).toHaveLength(1);
    const start = stops[0];
    start.focus();
    const startDate = start.dataset.date!;
    await userEvent.keyboard("{ArrowRight}");
    const next = document.activeElement as HTMLButtonElement;
    expect(next.dataset.date).toBe(new Date(Date.parse(startDate) + 864e5).toISOString().slice(0, 10));
    await userEvent.keyboard("{ArrowDown}");
    expect((document.activeElement as HTMLButtonElement).dataset.date).toBe(new Date(Date.parse(startDate) + 8 * 864e5).toISOString().slice(0, 10));
    await userEvent.keyboard("{ArrowUp}{ArrowLeft}");
    expect((document.activeElement as HTMLButtonElement).dataset.date).toBe(startDate);
  });

  it("Home and End go to the start and end of the week, PageDown to the next month", async () => {
    setup();
    const start = [...days()].find((b) => b.tabIndex === 0)!;
    start.focus();
    await userEvent.keyboard("{Home}");
    const monday = (document.activeElement as HTMLButtonElement).dataset.date!;
    expect(new Date(monday + "T00:00:00Z").getUTCDay()).toBe(1);
    await userEvent.keyboard("{End}");
    expect(new Date((document.activeElement as HTMLButtonElement).dataset.date! + "T00:00:00Z").getUTCDay()).toBe(0);
    const monthBefore = screen.getByRole("grid").getAttribute("aria-labelledby");
    await userEvent.keyboard("{PageDown}");
    await waitFor(() => expect(screen.getByRole("grid").getAttribute("aria-labelledby")).not.toBe(monthBefore));
    expect((document.activeElement as HTMLButtonElement).dataset.date).toBeTruthy();
  });

  it("Enter picks a day with times and shows that day's times; days without times are aria-disabled", async () => {
    setup();
    const open = [...days()].filter((b) => b.getAttribute("aria-disabled") === "false" && /time/.test(b.getAttribute("aria-label") ?? ""));
    expect(open.length).toBeGreaterThan(3);
    const closed = [...days()].find((b) => b.getAttribute("aria-disabled") === "true")!;
    expect(closed.getAttribute("aria-label")).toMatch(/no times/);
    const target = open[2];
    target.focus();
    await userEvent.keyboard("{Enter}");
    const group = await screen.findByRole("radiogroup", { name: new RegExp(`Times on .*${Number(target.dataset.date!.slice(8))}`) });
    expect(within(group).getAllByRole("radio").length).toBeGreaterThan(0);
  });

  it("times are a radio group: one checked at most, roving tab stop, arrows move and select", async () => {
    const { onSelect } = setup();
    const group = await screen.findByRole("radiogroup", { name: /Times on/ });
    const radios = within(group).getAllByRole("radio") as HTMLButtonElement[];
    expect(radios.every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
    expect(radios.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    radios[0].focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(radios[1]);
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ starts_at: expect.any(String) }));
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(radios[radios.length - 1]);
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(radios[0]); // wraps
  });

  it("the previous month button is off in the current month", () => {
    setup();
    expect((screen.getByRole("button", { name: "Previous month" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Next month" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// the confirmed screen

const booking = (over: Partial<PublicBooking> = {}): PublicBooking => ({
  status: "confirmed",
  starts_at: "2026-11-05T14:00:00.000Z",
  ends_at: "2026-11-05T14:30:00.000Z",
  meeting_type: "Intro call",
  host: "Ana Silva",
  location: { kind: "meet", value: null },
  meet_url: "https://meet.google.com/abc-defg-hij",
  attendee_timezone: "Europe/Berlin",
  ics_path: "/api/v1/booking/public/ics/tok_123",
  manage_token: "mtok",
  confirmation_message: "See you <b>there</b>",
  ...over,
});

describe("Confirmation", () => {
  const renderIt = (props: Partial<React.ComponentProps<typeof Confirmation>> = {}) =>
    render(<MemoryRouter><LayoutProvider value="desktop"><Confirmation booking={booking()} hostName="Ana Silva" tz="Europe/Berlin" hour12={false} {...props} /></LayoutProvider></MemoryRouter>);

  it("says who you are booked with, draws the check, and shows the time in the visitor's zone", () => {
    renderIt();
    expect(screen.getByRole("heading", { name: "You are booked with Ana Silva" })).toBeTruthy();
    expect(screen.getByTestId("check-badge").querySelector("path.bk-check")).toBeTruthy();
    expect(screen.getByText(/15:00 to 15:30/)).toBeTruthy(); // 14:00Z is 15:00 in Berlin in November
  });

  it("shows the host's time as well only when the zones differ", () => {
    const { unmount } = renderIt({ hostTimeZone: "America/New_York" });
    expect(screen.getByText("Ana Silva's time")).toBeTruthy();
    expect(screen.getByText(/09:00 to 09:30/)).toBeTruthy();
    unmount();
    renderIt({ hostTimeZone: "Europe/Berlin" });
    expect(screen.queryByText("Ana Silva's time")).toBeNull();
    expect(screen.getByText("When")).toBeTruthy();
  });

  it("offers Google, Outlook and .ics, with the right addresses", () => {
    renderIt();
    const g = screen.getByRole("link", { name: /Google$/ }) as HTMLAnchorElement;
    const o = screen.getByRole("link", { name: /Outlook/ }) as HTMLAnchorElement;
    const i = screen.getByRole("link", { name: /Apple or other/ }) as HTMLAnchorElement;
    const gu = new URL(g.href);
    expect(gu.host).toBe("calendar.google.com");
    expect(gu.searchParams.get("dates")).toBe("20261105T140000Z/20261105T143000Z");
    const ou = new URL(o.href);
    expect(ou.host).toBe("outlook.live.com");
    expect(ou.searchParams.get("startdt")).toBe("2026-11-05T14:00:00Z");
    expect(i.getAttribute("href")).toMatch(/\/api\/v1\/booking\/public\/ics\/tok_123$/);
    expect(i.hasAttribute("download")).toBe(true);
    for (const a of [g, o]) expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("links to the manage page and shows the host's message as text", () => {
    const { container } = renderIt();
    expect((screen.getByRole("link", { name: /Manage booking/ }) as HTMLAnchorElement).getAttribute("href")).toBe("/m/mtok");
    expect(container.querySelector("blockquote b")).toBeNull();
    expect(screen.getByText("See you <b>there</b>")).toBeTruthy();
  });

  it("says received, not booked, while the host still has to confirm", () => {
    renderIt({ booking: booking({ status: "received" }) });
    expect(screen.getByRole("heading", { name: "We received your booking" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// the live page, with the API mocked

function mount(path = "/book/ana") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/book/:ref" element={<PublicBookingPage mode="book" />} />
          <Route path="/b/:ref" element={<PublicBookingPage mode="link" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const liveSlots = () =>
  vi.spyOn(publicBookingApi, "pageSlots").mockImplementation(async (_s, b) => ({
    success: true as const,
    mode: "slots" as const,
    link_only_url: null,
    provider_degraded: false,
    attendee_timezone: b.attendee_timezone,
    host_timezone: "Asia/Kolkata",
    slots: sampleSlots({ from: b.from, to: b.to }, b.attendee_timezone, 30),
  }));

describe("the live page", () => {
  beforeEach(() => {
    vi.spyOn(publicBookingApi, "page").mockResolvedValue({ success: true, page: page(), meeting_types: [type("a", { questions: [{ id: "q1", label: "Your goal", type: "text", required: true }] })] });
  });

  it("shows a skeleton shaped like the page while it loads", () => {
    vi.spyOn(publicBookingApi, "page").mockReturnValue(new Promise(() => undefined));
    mount();
    expect(screen.getByTestId("public-loading")).toBeTruthy();
    expect(screen.getByRole("status", { name: /Loading the booking page/ })).toBeTruthy();
  });

  it("shows the one invalid-link screen for an unknown page, without saying why", async () => {
    vi.spyOn(publicBookingApi, "page").mockRejectedValue(new PublicApiError("Not found", 404, null));
    mount();
    expect(await screen.findByRole("heading", { name: "This link is not valid" })).toBeTruthy();
    expect(screen.getByText(/It may have expired or been switched off/)).toBeTruthy();
  });

  it("treats a link that is not even shaped like one (HTTP 400) like an unknown one, not as a connection problem", async () => {
    vi.spyOn(publicBookingApi, "page").mockRejectedValue(new PublicApiError("Bad request", 400, null));
    mount();
    expect(await screen.findByRole("heading", { name: "This link is not valid" })).toBeTruthy();
    expect(screen.queryByText(/check your connection/i)).toBeNull();
  });

  it("keeps a 400 with form violations out of the invalid-link class", () => {
    expect(new PublicApiError("x", 400, null).notFound).toBe(true);
    expect(new PublicApiError("x", 400, "bad", [{ field: "email", message: "no" }]).notFound).toBe(false);
    expect(new PublicApiError("x", 500, null).notFound).toBe(false);
    expect(new PublicApiError("x", 0, "network").notFound).toBe(false);
  });

  it("shows a try-again card for a network failure of the page", async () => {
    vi.spyOn(publicBookingApi, "page").mockRejectedValue(new PublicApiError("net", 0, "network"));
    mount();
    expect(await screen.findByRole("button", { name: /Try again/ })).toBeTruthy();
  });

  it("shows the no-times state with the host's links when nothing is open for months", async () => {
    vi.spyOn(publicBookingApi, "page").mockResolvedValue({ success: true, page: page({ links: [{ kind: "linkedin", url: "https://www.linkedin.com/in/ana" }] }), meeting_types: [type("a")] });
    vi.spyOn(publicBookingApi, "pageSlots").mockResolvedValue({ success: true, mode: "slots", link_only_url: null, provider_degraded: false, attendee_timezone: "UTC", slots: [] });
    mount();
    const empty = await screen.findByTestId("no-times", undefined, { timeout: 5000 });
    expect(within(empty).getByText(/No times are open right now/)).toBeTruthy();
    expect(within(empty).getByRole("link", { name: /LinkedIn/ })).toBeTruthy();
  });

  it("shows the offline state for a lost connection and recovers on Try again", async () => {
    vi.spyOn(publicBookingApi, "page").mockResolvedValue({ success: true, page: page(), meeting_types: [type("a")] });
    const slots = vi.spyOn(publicBookingApi, "pageSlots").mockRejectedValueOnce(new PublicApiError("net", 0, "network"));
    mount();
    expect(await screen.findByText(/You seem to be offline/)).toBeTruthy();
    liveSlots();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByRole("radiogroup", { name: /Times on/ })).toBeTruthy();
    expect(slots).toHaveBeenCalled();
  });

  async function toDetails() {
    const user = userEvent.setup();
    const group = await screen.findByRole("radiogroup", { name: /Times on/ });
    await user.click(within(group).getAllByRole("radio")[0]);
    await user.click(screen.getByRole("button", { name: /^Continue/ }));
    await screen.findByRole("heading", { name: "Your details" });
    return user;
  }

  it("moves focus to the step heading when the step changes", async () => {
    liveSlots();
    mount();
    await toDetails();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Your details"));
  });

  it("books with the idempotency key and an empty honeypot, then shows the confirmed screen", async () => {
    liveSlots();
    const book = vi.spyOn(publicBookingApi, "pageBook").mockResolvedValue({ success: true, booking: booking({ manage_token: "mt" }) });
    mount();
    const user = await toDetails();
    await user.type(screen.getByLabelText("Your name"), "Marta");
    await user.type(screen.getByLabelText("Your email"), "marta@example.com");
    await user.type(screen.getByLabelText(/Your goal/), "Ship it");
    await user.click(screen.getByRole("button", { name: "Confirm booking" }));
    expect(await screen.findByTestId("booking-confirmation")).toBeTruthy();
    const body = book.mock.calls[0][1];
    expect(body.idempotency_key).toBeTruthy();
    expect(body.website).toBeUndefined();
    expect(body.answers).toEqual({ q1: "Ship it" });
    expect(body.attendee_email).toBe("marta@example.com");
    expect(screen.getByText("Ana Silva's time")).toBeTruthy(); // the API said the host is in Kolkata
  });

  it("sends the honeypot when something filled it", async () => {
    liveSlots();
    const book = vi.spyOn(publicBookingApi, "pageBook").mockResolvedValue({ success: true, booking: booking() });
    mount();
    const user = await toDetails();
    await user.type(screen.getByLabelText("Your name"), "Bot");
    await user.type(screen.getByLabelText("Your email"), "bot@example.com");
    await user.type(screen.getByLabelText(/Your goal/), "x");
    fireEvent.change(document.querySelector('input[name="website"]')!, { target: { value: "http://spam" } });
    await user.click(screen.getByRole("button", { name: "Confirm booking" }));
    await waitFor(() => expect(book).toHaveBeenCalled());
    expect(book.mock.calls[0][1].website).toBe("http://spam");
  });

  it("validates before it talks to the server", async () => {
    liveSlots();
    const book = vi.spyOn(publicBookingApi, "pageBook");
    mount();
    const user = await toDetails();
    await user.click(screen.getByRole("button", { name: "Confirm booking" }));
    expect(await screen.findByText("Enter your name.")).toBeTruthy();
    expect(book).not.toHaveBeenCalled();
  });

  it("when the time was just taken: a plain notice, fresh times, a new key and the typed details are kept", async () => {
    liveSlots();
    const book = vi.spyOn(publicBookingApi, "pageBook").mockRejectedValueOnce(new PublicApiError("taken", 409, "slot_unavailable"));
    mount();
    const user = await toDetails();
    await user.type(screen.getByLabelText("Your name"), "Marta");
    await user.type(screen.getByLabelText("Your email"), "marta@example.com");
    await user.type(screen.getByLabelText(/Your goal/), "Ship it");
    await user.click(screen.getByRole("button", { name: "Confirm booking" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/That time was just taken/);
    const group = await screen.findByRole("radiogroup", { name: /Times on/ });
    expect(within(group).getAllByRole("radio").every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
    await user.click(within(group).getAllByRole("radio")[1]);
    await user.click(screen.getByRole("button", { name: /^Continue/ }));
    expect((await screen.findByLabelText("Your name") as HTMLInputElement).value).toBe("Marta");
    book.mockResolvedValueOnce({ success: true, booking: booking() });
    await user.click(screen.getByRole("button", { name: "Confirm booking" }));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(2));
    expect(book.mock.calls[1][1].idempotency_key).not.toBe(book.mock.calls[0][1].idempotency_key);
  });
});
