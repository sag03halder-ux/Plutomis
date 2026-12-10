import { describe, expect, it } from "vitest";
import { DECK_LINK_LENGTH, DECK_LINK_SAMPLE, PICKER_VARIABLES, applyFix, channelLimit, checkTemplate, counterState, insertAt, lengthWithDeckLink, renderTemplate, usesDeckLink } from "../template-variables";

const lead = { firstName: "Esha", fullName: "Esha Shah", company: "Acme", headline: "Founder at Acme", location: "" };

describe("renderTemplate", () => {
  it("fills every spelling the sender accepts and marks the gaps", () => {
    const r = renderTemplate("Hi {{first_name}} / {Lead First Name} / {{Lead First Name}} at {{company}} in {{location}}", lead);
    expect(r.text).toBe("Hi Esha / {Lead First Name} / Esha at Acme in ");
    expect(r.missing).toEqual(["{{location}}"]);
    expect(r.unknown).toEqual(["{Lead First Name}"]);
  });
  it("matches case-insensitively, like the sender", () => {
    expect(renderTemplate("{{FIRST_NAME}} {{sender first name}}", lead, { firstName: "Sam" }).text).toBe("Esha Sam");
  });
  it("leaves AI tags alone", () => {
    const r = renderTemplate("A {{AI:one line about them}}", lead);
    expect(r.segments[r.segments.length - 1]?.kind).toBe("ai");
  });
});

describe("checkTemplate", () => {
  it("suggests the closest variable for a wrong one and for the seeded single-brace camel case", () => {
    const c = checkTemplate({ message: "Hi {firstName}, loved your post", type: "follow_up" });
    expect(c.find((x) => x.id.startsWith("unknown"))?.fix).toEqual({ from: "{firstName}", to: "{{first_name}}" });
  });
  it("flags {{Lead Location}} because it is never replaced", () => {
    expect(checkTemplate({ message: "from {{Lead Location}}", type: "follow_up" })[0]).toMatchObject({ level: "error", fix: { to: "{{location}}" } });
  });
  it("applies the connection note limits and the URL warning", () => {
    expect(checkTemplate({ message: "x".repeat(250), type: "connection_request" })[0]?.level).toBe("warn");
    expect(checkTemplate({ message: "x".repeat(301), type: "connection_request" })[0]?.level).toBe("error");
    expect(checkTemplate({ message: "see https://a.co", type: "connection_request" }).some((x) => x.id === "url")).toBe(true);
    expect(checkTemplate({ message: "see https://a.co", type: "follow_up" }).some((x) => x.id === "url")).toBe(false);
  });
  it("asks for a subject on InMail and email", () => {
    expect(checkTemplate({ message: "hello", type: "inmail" }).some((x) => x.id === "subject-missing")).toBe(true);
    expect(checkTemplate({ message: "hello", subject: "Hi", type: "email" })).toEqual([]);
  });
  it("catches stray brackets and a long dash", () => {
    const ids = checkTemplate({ message: "Hi {{first_name} — hello", type: "follow_up" }).map((x) => x.id);
    expect(ids).toContain("brackets");
    expect(ids).toContain("emdash");
  });
  it("a clean message has no checks", () => {
    expect(checkTemplate({ message: "Hi {{first_name}}, quick question about {{company}}.", type: "connection_request" })).toEqual([]);
  });
});

describe("counter and editing helpers", () => {
  it("turns amber past the soft limit and red over the hard one", () => {
    const l = channelLimit("connection_request");
    expect([counterState(100, l), counterState(201, l), counterState(301, l)]).toEqual(["ok", "warn", "over"]);
  });
  it("applies a fix everywhere and inserts at the caret", () => {
    expect(applyFix("{a} {a}", { from: "{a}", to: "{{b}}" })).toBe("{{b}} {{b}}");
    expect(insertAt("Hi , x", 3, 3, "{{first_name}}")).toEqual({ value: "Hi {{first_name}}, x", caret: 17 });
  });
});

describe("the pitch deck link variable", () => {
  it("is in the picker with a plain label, in its own group, and the label has no dashes", () => {
    const v = PICKER_VARIABLES.find((x) => x.token === "{{deck_link}}");
    expect(v).toMatchObject({ label: "Pitch deck link", group: "Deck" });
    expect(v!.label).not.toMatch(/[–—]/);
  });
  it("is known in both spellings, so neither is flagged unknown, and the preview shows a stand-in link", () => {
    const r = renderTemplate("Deck: {{deck_link}} and {deck_link}", lead);
    expect(r.unknown).toEqual([]);
    expect(r.missing).toEqual([]);
    expect(r.text).toBe(`Deck: ${DECK_LINK_SAMPLE} and ${DECK_LINK_SAMPLE}`);
    expect(checkTemplate({ message: "Deck: {{deck_link}}", type: "follow_up" }).filter((c) => c.level === "error")).toEqual([]);
    const single = checkTemplate({ message: "Deck: {deck_link}", type: "follow_up" });
    expect(single).toEqual([expect.objectContaining({ level: "info", fix: { from: "{deck_link}", to: "{{deck_link}}" } })]);
  });
  it("is found in every spelling the normaliser knows", () => {
    for (const t of ["{{deck_link}}", "{deck_link}", "{{ Deck Link }}", "{{DECK_LINK}}", "{{pitch deck link}}"]) expect(usesDeckLink(t), t).toBe(true);
    for (const t of ["", "deck_link", "{{deck}}", "{{first_name}}", null, undefined]) expect(usesDeckLink(t as any), String(t)).toBe(false);
  });
  it("warns, with a page to fix it, only when the text uses it and the workspace has no deck", () => {
    const uses = { message: "Deck: {{deck_link}}", type: "follow_up" };
    expect(checkTemplate({ ...uses, hasDeck: false })).toEqual([expect.objectContaining({ id: "deck-missing", level: "warn", href: { to: "/raise/profile", label: "Upload your deck" } })]);
    expect(checkTemplate({ ...uses, hasDeck: true })).toEqual([]);
    expect(checkTemplate({ ...uses, hasDeck: null })).toEqual([]);
    expect(checkTemplate(uses)).toEqual([]);
    expect(checkTemplate({ message: "No variable here", type: "follow_up", hasDeck: false })).toEqual([]);
    expect(checkTemplate({ message: "Body", subject: "Deck {{deck_link}}", type: "email", hasDeck: false }).map((c) => c.id)).toEqual(["deck-missing"]);
    const [w] = checkTemplate({ ...uses, hasDeck: false });
    expect(w!.message).not.toMatch(/[–—]/);
  });
  it("counts the variable as the length of a real link, so a connection note cannot look shorter than it is", () => {
    expect(lengthWithDeckLink("{{deck_link}}")).toBe(DECK_LINK_LENGTH);
    expect(lengthWithDeckLink("a {deck_link} b {{deck_link}}")).toBe(2 + 2 * DECK_LINK_LENGTH + 3);
    const base = "x".repeat(300 - DECK_LINK_LENGTH);
    expect(checkTemplate({ message: `${base}{{deck_link}}`, type: "connection_request" }).some((c) => c.id === "length")).toBe(false);
    expect(checkTemplate({ message: `${base}y{{deck_link}}`, type: "connection_request" }).some((c) => c.id === "length")).toBe(true);
  });
});
