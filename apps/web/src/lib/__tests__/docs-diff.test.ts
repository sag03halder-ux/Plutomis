import { describe, expect, it } from "vitest";
import { diffLines, plainRefs } from "../docs/diff";
import { applyRefInfo, entityHref } from "../docs/doc-json";

describe("diffLines", () => {
  it("marks changed lines and keeps the rest", () => {
    expect(diffLines("a\nb\nc", "a\nB\nc")).toEqual([
      { kind: "same", text: "a" }, { kind: "remove", text: "b" }, { kind: "add", text: "B" }, { kind: "same", text: "c" },
    ]);
  });
  it("handles pure insert, pure delete and empty sides", () => {
    expect(diffLines("", "x\ny").map((l) => l.kind)).toEqual(["add", "add"]);
    expect(diffLines("x\ny", "").map((l) => l.kind)).toEqual(["remove", "remove"]);
    expect(diffLines("a\nc", "a\nb\nc").map((l) => l.kind)).toEqual(["same", "add", "same"]);
  });
  it("finds the common lines in the middle", () => {
    const lines = diffLines("1\n2\n3\n4\n5", "1\n3\n9\n5");
    expect(lines.filter((l) => l.kind === "same").map((l) => l.text)).toEqual(["1", "3", "5"]);
  });
});

describe("plainRefs", () => {
  it("shows refs as @names", () => expect(plainRefs("Ask [Ann](gp:user/u1) and [B \\[x\\]](gp:lead/l2)")).toBe("Ask @Ann and @B [x]"));
});

describe("applyRefInfo", () => {
  const doc = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "mention", attrs: { entityType: "lead", entityId: "l1", label: "Old name" } },
    { type: "mention", attrs: { entityType: "lead", entityId: "gone", label: "Deleted" } },
  ] }] };
  it("refreshes names and flags unavailable targets", () => {
    const out = applyRefInfo(doc, [
      { type: "lead", id: "l1", label: "New name", href: "/lead-sheets/s", available: true },
      { type: "lead", id: "gone", label: null, href: null, available: false },
    ]);
    const [a, b] = out.content![0]!.content!;
    expect(a!.attrs).toMatchObject({ label: "New name", unavailable: false, href: "/lead-sheets/s" });
    expect(b!.attrs).toMatchObject({ label: "Deleted", unavailable: true });
  });
  it("hrefs for records that have a page", () => {
    expect(entityHref("doc", "x")).toBe("/docs/x");
    expect(entityHref("lead", "x")).toBeNull();
  });
});
