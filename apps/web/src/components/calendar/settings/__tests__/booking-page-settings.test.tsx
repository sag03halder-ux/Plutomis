// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/http";
import type { BookingPage, HostPageResponse } from "@/lib/api/booking-api";

const h = vi.hoisted(() => ({
  hostPage: { data: undefined as unknown, isPending: false, isError: false },
  canWrite: true,
  invalidate: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: h.toastError, success: h.toastSuccess, message: vi.fn() } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Anna Weber" } }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: h.canWrite, isAdmin: true, role: h.canWrite ? "owner" : "viewer" }) }));
vi.mock("@/hooks/useBooking", () => ({
  useHostPage: () => h.hostPage,
  useInvalidateBooking: () => h.invalidate,
  useMeetingTypes: () => ({ data: [{ id: "t1", description: "A first chat", location_kind: "meet", questions: [], link_only_url: null }] }),
}));
// the real preview component is another builder's; here only its inputs matter
vi.mock("@/components/booking-public/BookingPagePreview", () => ({
  BookingPagePreview: (p: { page: { photo_url: string | null; headline: string | null; title: string | null }; meetingTypes: { name: string }[]; device?: string }) => (
    <div data-testid="preview" data-device={p.device} data-photo={p.page.photo_url ?? ""}>{p.page.headline}|{p.page.title}|{p.meetingTypes.map((t) => t.name).join(",")}</div>
  ),
}));
vi.mock("@/lib/api/booking-api", async (orig) => {
  const real = await orig<typeof import("@/lib/api/booking-api")>();
  return { ...real, bookingApi: { ...real.bookingApi, putPage: vi.fn(), uploadPageImage: vi.fn(), removePageImage: vi.fn(), slugCheck: vi.fn().mockResolvedValue({ available: true, reason: null }) } };
});
// the browser-only part (decode, canvas) is replaced; the checks and math stay real
vi.mock("@/lib/booking-image", async (orig) => {
  const real = await orig<typeof import("@/lib/booking-image")>();
  return {
    ...real,
    loadImageFile: vi.fn(async (file: File) => {
      const c = real.validateImageFile(file);
      if (!c.ok) throw new real.ImagePickError(c.message);
      return { img: document.createElement("img"), url: "blob:source", width: 2000, height: 1500, type: "image/png" };
    }),
    renderImage: vi.fn(async (kind: string) => ({ blob: new Blob(["x"], { type: "image/webp" }), filename: `${kind}.webp`, width: 512, height: 512 })),
  };
});

import { bookingApi } from "@/lib/api/booking-api";
import { BookingPageSettings } from "../BookingPageSettings";

const page = (over: Partial<BookingPage> = {}): BookingPage => ({
  slug: "anna", title: "Book Anna", intro: "Hi", headline: "Founder", about: "About me", cover_preset: null, links: [], photo_url: null, cover_url: null, logo_url: null,
  accent: "primary", confirmation_message: null, meeting_type_ids: ["t1"], is_enabled: true, version: 3, host_user_id: "u1", path: "/book/anna", ...over,
});
const response = (p: BookingPage | null): HostPageResponse => ({ page: p, suggested_slug: "anna", meeting_types: [{ id: "t1", name: "Intro call", slug: "intro", duration_min: 30, is_active: true, link_only: false }] });

const mount = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><BookingPageSettings /></MemoryRouter></QueryClientProvider>);
const png = (name = "me.png", type = "image/png") => new File([new Uint8Array([1, 2, 3])], name, { type });
const choose = async (kind: "photo" | "cover" | "logo", file: File) => {
  const input = screen.getByTestId(`file-${kind}`) as HTMLInputElement;
  // user-event drops files that do not match `accept`; the real browser filters the same way, so the refusal tests go through fireEvent
  fireEvent.change(input, { target: { files: [file] } });
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  URL.createObjectURL = vi.fn(() => `blob:staged-${Math.random().toString(16).slice(2)}`);
  URL.revokeObjectURL = vi.fn();
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  h.hostPage = { data: response(page()), isPending: false, isError: false };
  h.canWrite = true;
  vi.clearAllMocks();
  vi.mocked(bookingApi.slugCheck).mockResolvedValue({ available: true, reason: null });
});
afterEach(cleanup);

describe("helper text and layout", () => {
  it("says, before any upload, that photo, cover and logo are visible to anyone with the link", () => {
    mount();
    expect(screen.getByTestId("public-note")).toHaveTextContent(/photo, cover and logo are public/i);
    expect(screen.getByTestId("public-note")).toHaveTextContent(/anyone who has your page link/i);
  });
  it("shows the six built-in covers as a radio group and the preview with the phone/desktop toggle", () => {
    mount();
    const group = screen.getByRole("radiogroup", { name: /built-in cover/i });
    expect(within(group).getAllByRole("radio")).toHaveLength(6);
    for (const n of ["Waves", "Grid", "Dots", "Blobs", "Rays", "Plain"]) expect(within(group).getByRole("radio", { name: `${n} cover` })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Phone preview" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Desktop preview" })).toBeInTheDocument();
  });
  it("the preview follows unsaved typing, the device toggle and the ticked meeting types", async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.getByTestId("preview")).toHaveTextContent("Founder|Book Anna|Intro call");
    await user.clear(screen.getByLabelText("Headline"));
    await user.type(screen.getByLabelText("Headline"), "CEO");
    expect(screen.getByTestId("preview")).toHaveTextContent("CEO|Book Anna|Intro call");
    await user.click(screen.getByRole("radio", { name: "Desktop preview" }));
    expect(screen.getByTestId("preview")).toHaveAttribute("data-device", "desktop");
    await user.click(screen.getByRole("checkbox", { name: /Intro call/ }));
    expect(screen.getByTestId("preview")).toHaveTextContent("CEO|Book Anna|");
    expect(screen.getByTestId("preview").textContent).not.toContain("Intro call");
  });
  it("has the small-screen Edit and Preview toggle", async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("pictures: nothing is uploaded before the host confirms and saves", () => {
  it("picking a file only opens the cropper; Cancel stages and uploads nothing", async () => {
    const user = userEvent.setup();
    mount();
    await choose("photo", png());
    expect(await screen.findByRole("dialog", { name: /position your photo/i })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent(/nothing is uploaded until you save/i);
    expect(screen.getByRole("dialog")).toHaveTextContent(/visible to anyone who has the page link/i);
    expect(bookingApi.uploadPageImage).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bookingApi.uploadPageImage).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: /unsaved changes/i })).toBeNull();
  });
  it("Use stages it (preview shows the blob url at once), still no upload; Save uploads exactly that one picture", async () => {
    const user = userEvent.setup();
    vi.mocked(bookingApi.uploadPageImage).mockResolvedValue({ page: page({ version: 4 }) });
    mount();
    await choose("photo", png());
    await user.click(await screen.findByRole("button", { name: "Use this photo" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("preview").getAttribute("data-photo")).toMatch(/^blob:staged-/);
    expect(bookingApi.uploadPageImage).not.toHaveBeenCalled();
    const bar = screen.getByRole("region", { name: /unsaved changes/i });
    expect(bar).toHaveTextContent(/1 picture will be uploaded when you save/i);
    await user.click(within(bar).getByRole("button", { name: "Save booking page" }));
    await waitFor(() => expect(bookingApi.uploadPageImage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(bookingApi.uploadPageImage).mock.calls[0]![0]).toBe("photo");
    expect(vi.mocked(bookingApi.uploadPageImage).mock.calls[0]![2]).toBe("photo.webp");
    expect(bookingApi.putPage).not.toHaveBeenCalled(); // text did not change
    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalled());
    expect(h.invalidate).toHaveBeenCalled();
  });
  it("Discard drops a staged picture without any request", async () => {
    const user = userEvent.setup();
    mount();
    await choose("cover", png());
    await user.click(await screen.findByRole("button", { name: "Use this cover" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("region", { name: /unsaved changes/i })).toBeNull();
    expect(bookingApi.uploadPageImage).not.toHaveBeenCalled();
  });
  it("saves the text first (with the version), then the picture", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    vi.mocked(bookingApi.putPage).mockImplementation(async () => { order.push("put"); return { page: page({ version: 4 }) }; });
    vi.mocked(bookingApi.uploadPageImage).mockImplementation(async () => { order.push("upload"); return { page: page({ version: 5 }) }; });
    mount();
    await user.type(screen.getByLabelText("Headline"), " and more");
    await choose("logo", png("logo.png"));
    await user.click(await screen.findByRole("button", { name: "Use this logo" }));
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    await waitFor(() => expect(order).toEqual(["put", "upload"]));
    expect(vi.mocked(bookingApi.putPage).mock.calls[0]![0]).toMatchObject({ headline: "Founder and more", version: 3 });
  });
  it("Remove is staged and only sent on Save (removePageImage)", async () => {
    const user = userEvent.setup();
    h.hostPage = { data: response(page({ photo_url: "/api/v1/booking/public/page/anna/image/photo?v=2" })), isPending: false, isError: false };
    vi.mocked(bookingApi.removePageImage).mockResolvedValue({ page: page({ version: 4 }) });
    mount();
    await user.click(within(screen.getByTestId("image-photo")).getByRole("button", { name: "Remove" }));
    expect(bookingApi.removePageImage).not.toHaveBeenCalled();
    expect(screen.getByTestId("image-photo")).toHaveTextContent(/will be removed when you save/i);
    expect(screen.getByTestId("preview").getAttribute("data-photo")).toBe("");
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    await waitFor(() => expect(bookingApi.removePageImage).toHaveBeenCalledWith("photo"));
  });
  it("choosing a built-in cover over an uploaded one stages the removal of the upload", async () => {
    const user = userEvent.setup();
    h.hostPage = { data: response(page({ cover_url: "/api/v1/booking/public/page/anna/image/cover?v=1" })), isPending: false, isError: false };
    vi.mocked(bookingApi.putPage).mockResolvedValue({ page: page({ cover_preset: "dots" }) });
    vi.mocked(bookingApi.removePageImage).mockResolvedValue({ page: page() });
    mount();
    await user.click(screen.getByRole("radio", { name: "Dots cover" }));
    expect(screen.getByRole("radio", { name: "Dots cover" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    await waitFor(() => expect(bookingApi.putPage).toHaveBeenCalled());
    expect(vi.mocked(bookingApi.putPage).mock.calls[0]![0]).toMatchObject({ cover_preset: "dots" });
    await waitFor(() => expect(bookingApi.removePageImage).toHaveBeenCalledWith("cover"));
  });
  it("arrow keys move through the built-in covers", async () => {
    const user = userEvent.setup();
    mount();
    screen.getByRole("radio", { name: "Waves cover" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Grid cover" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Grid cover" })).toHaveFocus();
  });
});

describe("file validation messages", () => {
  it.each([["a.gif", "image/gif", "GIF"], ["a.svg", "image/svg+xml", "SVG"], ["a.pdf", "application/pdf", "PDF"]])("refuses %s with a clear message and never opens the cropper", async (name, type, word) => {
    mount();
    await choose("photo", new File([new Uint8Array([1])], name, { type }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(word);
    expect(alert).toHaveTextContent("JPEG, PNG or WebP");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bookingApi.uploadPageImage).not.toHaveBeenCalled();
  });
  it("the file input only offers jpeg, png and webp", () => {
    mount();
    expect(screen.getByTestId("file-photo")).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  });
});

describe("errors and conflicts", () => {
  const stageAndSave = async (user: ReturnType<typeof userEvent.setup>) => {
    await choose("photo", png());
    await user.click(await screen.findByRole("button", { name: "Use this photo" }));
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
  };
  it.each([[413, /too large/], [415, /JPEG, PNG or WebP/], [429, /last hour/]])("an upload answered %s says it in plain words and keeps the picture for another try", async (status, re) => {
    const user = userEvent.setup();
    vi.mocked(bookingApi.uploadPageImage).mockRejectedValue(new ApiError("raw server text", status as number));
    mount();
    await stageAndSave(user);
    const photo = screen.getByTestId("image-photo");
    await waitFor(() => expect(within(photo).getByRole("alert")).toHaveTextContent(re));
    expect(within(photo).getByRole("alert")).not.toHaveTextContent("raw server text");
    expect(photo).toHaveTextContent(/not saved yet/i);
    expect(h.toastError).toHaveBeenCalled();
  });
  it("a text save refused with 409 stale reloads and uploads nothing", async () => {
    const user = userEvent.setup();
    vi.mocked(bookingApi.putPage).mockRejectedValue(new ApiError("Someone else changed this", 409, "stale"));
    mount();
    await user.type(screen.getByLabelText("Headline"), "x");
    await choose("photo", png());
    await user.click(await screen.findByRole("button", { name: "Use this photo" }));
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    await waitFor(() => expect(h.toastError).toHaveBeenCalled());
    expect(h.invalidate).toHaveBeenCalled();
    expect(bookingApi.uploadPageImage).not.toHaveBeenCalled();
    expect(screen.getByTestId("image-photo")).toHaveTextContent(/not saved yet/i); // the picture is still there to save again
  });
  it("sends the page version with the text and shows a field error from the server", async () => {
    const user = userEvent.setup();
    vi.mocked(bookingApi.putPage).mockRejectedValue(new ApiError("bad", 400, null, { violations: [{ field: "headline", message: "headline: too long" }] }));
    mount();
    await user.type(screen.getByLabelText("Headline"), "x");
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    expect(await screen.findByText("too long")).toBeInTheDocument();
    expect(vi.mocked(bookingApi.putPage).mock.calls[0]![0]).toMatchObject({ version: 3 });
  });
  it("shows a saving state while the request runs", async () => {
    const user = userEvent.setup();
    let release: (v: { page: BookingPage }) => void = () => {};
    vi.mocked(bookingApi.putPage).mockReturnValue(new Promise((r) => { release = r; }));
    mount();
    await user.type(screen.getByLabelText("Headline"), "x");
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    expect(await screen.findByRole("button", { name: /Saving/ })).toBeDisabled();
    release({ page: page() });
  });
});

describe("links", () => {
  it("validates inline: https only, no javascript:, at most four", async () => {
    const user = userEvent.setup();
    mount();
    const add = () => screen.getByRole("button", { name: /Add a link/ });
    await user.click(add());
    const input = screen.getByLabelText("Link 1 address");
    await user.type(input, "javascript:alert(1)");
    await user.tab();
    expect(await screen.findByText(/Only https:\/\/ addresses are allowed/)).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Save booking page" })).toBeDisabled();
    expect(screen.getByRole("region", { name: /unsaved changes/i })).toHaveTextContent(/Fix the links marked in red/);
    await user.clear(input);
    await user.type(input, "https://example.com/anna");
    await user.tab();
    expect(screen.queryByText(/Only https:\/\/ addresses are allowed/)).toBeNull();
    expect(screen.getByRole("button", { name: "Save booking page" })).toBeEnabled();
    for (let i = 0; i < 3; i++) await user.click(add());
    expect(screen.getAllByLabelText(/Link \d address/)).toHaveLength(4);
    expect(add()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Remove link 2" }));
    expect(add()).toBeEnabled();
  });
  it("sends only valid links (https) in the save body", async () => {
    const user = userEvent.setup();
    vi.mocked(bookingApi.putPage).mockResolvedValue({ page: page() });
    mount();
    await user.click(screen.getByRole("button", { name: /Add a link/ }));
    await user.type(screen.getByLabelText("Link 1 address"), "https://www.linkedin.com/in/anna");
    await user.click(screen.getByRole("button", { name: /Add a link/ })); // an empty second row is left out
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    await waitFor(() => expect(bookingApi.putPage).toHaveBeenCalled());
    expect(vi.mocked(bookingApi.putPage).mock.calls[0]![0]).toMatchObject({ links: [{ kind: "linkedin", url: "https://www.linkedin.com/in/anna" }] });
  });
});

describe("a viewer reads, never writes", () => {
  it("disables every field, hides upload, remove, add link and the save bar", () => {
    h.canWrite = false;
    h.hostPage = { data: response(page({ photo_url: "/p?v=1", links: [{ kind: "website", url: "https://a.com/" }] })), isPending: false, isError: false };
    mount();
    expect(screen.getByText(/You can look, not change/)).toBeInTheDocument();
    for (const label of ["Headline", "About", "Title", "Short intro", "Message after booking"]) expect(screen.getByLabelText(label)).toBeDisabled();
    expect(screen.getByLabelText("Link 1 address")).toBeDisabled();
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Upload|Change/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add a link/ })).toBeNull();
    expect(screen.queryByRole("region", { name: /unsaved changes/i })).toBeNull();
    for (const r of screen.getAllByRole("radio").filter((x) => !/preview/i.test(x.getAttribute("aria-label") ?? ""))) expect(r).toBeDisabled();
    expect(screen.getByTestId("preview")).toBeInTheDocument(); // the preview stays
  });
});

describe("first page", () => {
  it("with no page yet the picture waits for the page: save sends the text, then the picture", async () => {
    const user = userEvent.setup();
    h.hostPage = { data: response(null), isPending: false, isError: false };
    const order: string[] = [];
    vi.mocked(bookingApi.putPage).mockImplementation(async () => { order.push("put"); return { page: page() }; });
    vi.mocked(bookingApi.uploadPageImage).mockImplementation(async () => { order.push("upload"); return { page: page() }; });
    mount();
    await choose("photo", png());
    await user.click(await screen.findByRole("button", { name: "Use this photo" }));
    await user.click(screen.getByRole("button", { name: "Save booking page" }));
    await waitFor(() => expect(order).toEqual(["put", "upload"]));
    expect("version" in vi.mocked(bookingApi.putPage).mock.calls[0]![0]).toBe(false);
  });
});
