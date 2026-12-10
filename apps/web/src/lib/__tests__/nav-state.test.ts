import { describe, expect, it } from "vitest";
import { isGroupOpen, parseNavState, toggleGroup } from "../nav-state";
import { addPin, isPinned, MAX_PINS, parsePins, removePin } from "../pins";
import { MAX_RECENTS, parseRecents, pushRecent } from "../recents";

describe("nav group state", () => {
  it("ignores junk in storage", () => {
    expect(parseNavState("not json")).toEqual({});
    expect(parseNavState("[1]")).toEqual({});
    expect(parseNavState('{"Workspace":true,"x":"yes"}')).toEqual({ Workspace: true });
  });
  it("uses the default until the user chooses, and always opens the group with the active page", () => {
    expect(isGroupOpen({}, "Workspace", false, false)).toBe(false);
    expect(isGroupOpen({ Workspace: true }, "Workspace", false, false)).toBe(true);
    expect(isGroupOpen({ Workspace: false }, "Workspace", false, true)).toBe(true);
  });
  it("toggles from what is shown, not from the stored value", () => {
    expect(toggleGroup({}, "Workspace", false)).toEqual({ Workspace: true });
    expect(toggleGroup({ Workspace: true }, "Workspace", true)).toEqual({ Workspace: false });
  });
});

describe("pins", () => {
  it("accepts only in-app paths with a title", () => {
    const raw = JSON.stringify([{ url: "/campaigns", title: "Campaigns" }, { url: "https://evil.example", title: "x" }, { url: "//evil.example", title: "x" }, { url: "/a", title: "" }]);
    expect(parsePins(raw)).toEqual([{ url: "/campaigns", title: "Campaigns" }]);
  });
  it("does not pin twice and keeps the newest when full", () => {
    let pins = addPin([], { url: "/a", title: "A" });
    expect(addPin(pins, { url: "/a", title: "A again" })).toBe(pins);
    for (let i = 0; i < MAX_PINS + 2; i++) pins = addPin(pins, { url: `/p${i}`, title: `P${i}` });
    expect(pins).toHaveLength(MAX_PINS);
    expect(isPinned(pins, "/a")).toBe(false);
    expect(isPinned(pins, `/p${MAX_PINS + 1}`)).toBe(true);
  });
  it("removes a pin", () => {
    expect(removePin([{ url: "/a", title: "A" }, { url: "/b", title: "B" }], "/a")).toEqual([{ url: "/b", title: "B" }]);
  });
});

describe("recents", () => {
  it("puts the newest visit first and moves a repeat to the front", () => {
    let list = pushRecent([], { url: "/a", title: "A" });
    list = pushRecent(list, { url: "/b", title: "B" });
    list = pushRecent(list, { url: "/a", title: "A" });
    expect(list.map((r) => r.url)).toEqual(["/a", "/b"]);
  });
  it("skips sign in and developer pages and caps the list", () => {
    expect(pushRecent([], { url: "/auth", title: "Sign in" })).toEqual([]);
    expect(pushRecent([], { url: "/dev/design-system", title: "DS" })).toEqual([]);
    let list: ReturnType<typeof pushRecent> = [];
    for (let i = 0; i < MAX_RECENTS + 3; i++) list = pushRecent(list, { url: `/p${i}`, title: `P${i}` });
    expect(list).toHaveLength(MAX_RECENTS);
  });
  it("ignores junk in storage", () => {
    expect(parseRecents('{"a":1}')).toEqual([]);
  });
});
