import { describe, expect, it } from "vitest";
import {
  emptyPersonProgress,
  emptyWorkspaceProgress,
  parsePersonProgress,
  parseWorkspaceProgress,
  personKey,
  withCheck,
  withHelpful,
  withMarked,
  withRead,
  withTourDone,
  workspaceKey,
} from "../progress";
import { parseInline, stripInline, inlineLinks } from "../inline";

describe("progress storage", () => {
  it("keys are per person, and per workspace for the work state", () => {
    expect(workspaceKey("u1", "w1")).not.toBe(workspaceKey("u1", "w2"));
    expect(workspaceKey("u1", "w1")).not.toBe(workspaceKey("u2", "w1"));
    expect(personKey("u1")).not.toBe(personKey("u2"));
  });

  it("a blocked, empty, broken or foreign value reads as empty, never throws", () => {
    for (const raw of [null, "", "{oops", "null", "42", '"x"', "[]"]) {
      expect(parseWorkspaceProgress(raw)).toEqual(emptyWorkspaceProgress());
      expect(parsePersonProgress(raw)).toEqual(emptyPersonProgress());
    }
  });

  it("keeps only what it understands", () => {
    const p = parseWorkspaceProgress(JSON.stringify({ tours: ["inbox", 3, null], read: "nope", checks: { welcome: ["0:1", 5], bad: "x" }, marked: ["reply"], extra: 1 }));
    expect(p).toEqual({ v: 1, tours: ["inbox"], read: [], checks: { welcome: ["0:1"], bad: [] }, marked: ["reply"] });
    expect(parsePersonProgress(JSON.stringify({ welcomeSeen: "yes", helpful: { a: "yes", b: "maybe" } }))).toEqual({ v: 1, welcomeSeen: false, helpful: { a: "yes" } });
  });

  it("updates are small and do not duplicate", () => {
    let p = emptyWorkspaceProgress();
    p = withTourDone(withTourDone(p, "inbox"), "inbox");
    p = withRead(p, "welcome");
    p = withCheck(p, "welcome", "3:0", true);
    p = withCheck(p, "welcome", "3:0", true);
    p = withCheck(p, "welcome", "3:1", true);
    p = withCheck(p, "welcome", "3:0", false);
    p = withMarked(p, "reply", true);
    expect(p).toEqual({ v: 1, tours: ["inbox"], read: ["welcome"], checks: { welcome: ["3:1"] }, marked: ["reply"] });
    expect(withMarked(p, "reply", false).marked).toEqual([]);
    let q = withHelpful(emptyPersonProgress(), "welcome", "yes");
    expect(q.helpful).toEqual({ welcome: "yes" });
    q = withHelpful(q, "welcome", null);
    expect(q.helpful).toEqual({});
  });
});

describe("inline markup", () => {
  it("reads bold, code and internal links", () => {
    expect(parseInline("A **b** `c` [d](/lists) e")).toEqual([
      { kind: "text", text: "A " }, { kind: "bold", text: "b" }, { kind: "text", text: " " }, { kind: "code", text: "c" }, { kind: "text", text: " " },
      { kind: "link", text: "d", to: "/lists" }, { kind: "text", text: " e" },
    ]);
  });
  it("leaves stray markers and outside links as plain text", () => {
    expect(stripInline("2 * 3 and [x](https://evil.example)")).toBe("2 * 3 and [x](https://evil.example)");
    expect(inlineLinks("[x](https://evil.example) [y](//evil.example)")).toEqual([]);
  });
  it("lists the links in a text", () => {
    expect(inlineLinks("[a](/accounts) and [b](/guides/welcome#x)")).toEqual(["/accounts", "/guides/welcome#x"]);
  });
});
