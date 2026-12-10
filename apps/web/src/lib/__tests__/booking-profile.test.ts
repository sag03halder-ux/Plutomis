import { describe, expect, it } from "vitest";
import { MAX_LINKS, blankForm, cleanLinks, formFromPage, hasLinkProblem, imageSrc, linkError, newLinkRow, sameForm, toPreviewMeetingTypes, toPreviewPage, toSaveBody } from "../booking-profile";
import type { BookingPage } from "@/lib/api/booking-api";

describe("linkError", () => {
  it("accepts https addresses and treats an empty row as nothing to check", () => {
    expect(linkError("https://www.linkedin.com/in/anna")).toBeNull();
    expect(linkError("  https://example.com/a?b=1  ")).toBeNull();
    expect(linkError("")).toBeNull();
    expect(linkError("   ")).toBeNull();
  });
  it("refuses http, javascript:, data:, ftp and mailto", () => {
    expect(linkError("http://example.com")).toMatch(/https/);
    expect(linkError("javascript:alert(1)")).toMatch(/https/);
    expect(linkError("JaVaScRiPt:alert(1)")).toMatch(/https/);
    expect(linkError("data:text/html,<b>x</b>")).toMatch(/https/);
    expect(linkError("ftp://example.com")).toMatch(/https/);
    expect(linkError("mailto:a@b.co")).toMatch(/https/);
  });
  it("tells the person to add https:// when they typed a bare domain", () => {
    expect(linkError("example.com/anna")).toMatch(/Start the address with https/);
  });
  it("refuses spaces, credentials, hosts without a dot and very long addresses", () => {
    expect(linkError("https://exa mple.com")).toMatch(/spaces/);
    expect(linkError("https://user:pw@example.com")).toMatch(/user name/);
    expect(linkError("https://localhost")).toMatch(/web address/);
    expect(linkError(`https://example.com/${"a".repeat(400)}`)).toMatch(/under/);
    expect(linkError("not a link at all")).not.toBeNull();
  });
});

describe("cleanLinks", () => {
  it("drops empty and invalid rows and keeps at most four", () => {
    const rows = [newLinkRow("website", "https://a.com"), newLinkRow("x", ""), newLinkRow("other", "javascript:alert(1)"), newLinkRow("linkedin", "https://b.com"), newLinkRow("youtube", "https://c.com"), newLinkRow("other", "https://d.com"), newLinkRow("other", "https://e.com")];
    const out = cleanLinks(rows);
    expect(out.map((l) => l.url)).toEqual(["https://a.com/", "https://b.com/", "https://c.com/", "https://d.com/"]);
    expect(out.length).toBeLessThanOrEqual(MAX_LINKS);
    expect(out.every((l) => l.url.startsWith("https://"))).toBe(true);
  });
  it("flags a problem for an invalid row or more than four rows", () => {
    expect(hasLinkProblem([newLinkRow("website", "http://x.com")])).toBe(true);
    expect(hasLinkProblem([newLinkRow("website", "")])).toBe(false);
    expect(hasLinkProblem(Array.from({ length: 5 }, () => newLinkRow("website", "https://x.com")))).toBe(true);
  });
});

const page = (over: Partial<BookingPage> = {}): BookingPage => ({
  slug: "anna", title: "Book Anna", intro: "Hi", headline: "Founder", about: "About me", cover_preset: "waves", links: [{ kind: "website", url: "https://a.com/" }],
  photo_url: "/api/v1/booking/public/page/anna/image/photo?v=2", cover_url: null, logo_url: null, accent: "green", confirmation_message: "Thanks", meeting_type_ids: ["t1"], is_enabled: true, version: 3, host_user_id: "u1", path: "/book/anna", ...over,
});

describe("toPreviewPage", () => {
  const imgs = { photo: "blob:http://x/1", cover: null, logo: "/api/logo?v=1" };
  it("maps the unsaved form and the pictures to the public page's data", () => {
    const f = { ...formFromPage(page()), title: "  New title ", headline: "Head", links: [newLinkRow("linkedin", "https://l.com/in/a"), newLinkRow("x", "javascript:1")] };
    const p = toPreviewPage(f, imgs, "Anna Weber");
    expect(p).toEqual({
      title: "New title", intro: "Hi", accent: "green", host_name: "Anna Weber", headline: "Head", about: "About me", cover_preset: "waves",
      photo_url: "blob:http://x/1", cover_url: null, logo_url: "/api/logo?v=1", links: [{ kind: "linkedin", url: "https://l.com/in/a" }],
    });
  });
  it("turns blank text into null and an empty name into a visible placeholder", () => {
    const p = toPreviewPage(blankForm("s"), { photo: null, cover: null, logo: null }, "  ");
    expect(p).toMatchObject({ title: null, intro: null, headline: null, about: null, cover_preset: null, host_name: "Your name", links: [], accent: "primary" });
  });
  it("never invents content the host did not write", () => {
    const p = toPreviewPage(blankForm("s"), { photo: null, cover: null, logo: null }, "Anna");
    expect(Object.values(p).filter((v) => typeof v === "string")).toEqual(["primary", "Anna"]);
  });
});

describe("toPreviewMeetingTypes", () => {
  it("uses the full type for location, description and questions, and plain fields while it is not loaded", () => {
    const chosen = [{ id: "t1", name: "Intro", duration_min: 30, link_only: false }, { id: "t2", name: "Ext", duration_min: 15, link_only: true }];
    const full = [{ id: "t1", description: "Talk", location_kind: "phone" as const, questions: [], link_only_url: null }];
    const [a, b] = toPreviewMeetingTypes(chosen, full);
    expect(a).toMatchObject({ key: "t1", name: "Intro", description: "Talk", location_kind: "phone", duration_min: 30 });
    expect(b).toMatchObject({ key: "t2", description: null, location_kind: "external_link" });
    expect(toPreviewMeetingTypes(chosen, undefined)[0]).toMatchObject({ description: null, location_kind: "meet" });
  });
});

describe("toSaveBody and sameForm", () => {
  it("sends nulls for blanks, clean links and the version only when known", () => {
    const f = { ...blankForm(" Anna "), headline: " ", links: [newLinkRow("website", "https://a.com"), newLinkRow("x", "")] };
    const b = toSaveBody(f);
    expect(b).toMatchObject({ slug: "anna", headline: null, about: null, links: [{ kind: "website", url: "https://a.com/" }] });
    expect("version" in b).toBe(false);
    expect(toSaveBody(f, 7).version).toBe(7);
  });
  it("sees a change, but not a blank link row or the throwaway row keys", () => {
    const base = formFromPage(page());
    expect(sameForm(base, formFromPage(page()))).toBe(true);
    expect(sameForm(base, { ...base, links: [...base.links, newLinkRow("x", "")] })).toBe(true);
    expect(sameForm(base, { ...base, about: "changed" })).toBe(false);
    expect(sameForm(base, { ...base, cover_preset: "dots" })).toBe(false);
  });
});

describe("imageSrc", () => {
  it("passes blob, data and absolute urls through and prefixes relative API paths", () => {
    expect(imageSrc("blob:http://x/1", "https://api")).toBe("blob:http://x/1");
    expect(imageSrc("data:image/png;base64,AA", "https://api")).toBe("data:image/png;base64,AA");
    expect(imageSrc("/api/v1/x?v=1", "https://api")).toBe("https://api/api/v1/x?v=1");
    expect(imageSrc(null, "https://api")).toBeNull();
  });
});
