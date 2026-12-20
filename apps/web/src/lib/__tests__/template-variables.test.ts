import { describe, expect, it } from "vitest";
import { applyFix, channelLimit, checkTemplate, counterState, insertAt, renderTemplate } from "../template-variables";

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
