import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { describeMark, formatMarkDate, NOTE_MAX, PERMANENT_NOTE } from "../QualifiedMark";
import type { QualifiedMark } from "@/lib/api/funnel-api";

const mark = (over: Partial<QualifiedMark> = {}): QualifiedMark => ({ at: "2026-11-01T23:30:00.000Z", by: "human", actor_id: "u1", source: "human", note: null, ...over });

describe("describeMark", () => {
  it("says a person for a human mark and the AI bot for a bot mark", () => {
    expect(describeMark(mark()).line).toBe("A person marked this lead qualified on 1 Nov 2026");
    expect(describeMark(mark({ by: "bot", source: "derived" })).line).toBe("The AI bot marked this lead qualified on 1 Nov 2026");
    expect(describeMark(mark({ by: "system" })).who).toBe("The system");
  });
  it("carries the note, trimmed, and null when empty", () => {
    expect(describeMark(mark({ note: "  Asked for pricing  " })).note).toBe("Asked for pricing");
    expect(describeMark(mark({ note: "   " })).note).toBeNull();
    expect(describeMark(mark()).note).toBeNull();
  });
  it("formats the date in UTC so it does not depend on the machine", () => {
    expect(formatMarkDate("2026-01-05T00:00:00Z")).toBe("5 Jan 2026");
    expect(formatMarkDate("2026-12-31T23:59:59Z")).toBe("31 Dec 2026");
  });
  it("copes with a missing or bad time", () => {
    expect(formatMarkDate(null)).toBe("");
    expect(formatMarkDate("nope")).toBe("");
    expect(describeMark(mark({ at: null })).line).toBe("A person marked this lead qualified");
  });
});

describe("QualifiedMark source", () => {
  const src = readFileSync(resolve(__dirname, "../QualifiedMark.tsx"), "utf8");
  it("has no way to undo a mark", () => {
    expect(src.toLowerCase()).not.toContain("unqualify");
    expect(src.toLowerCase()).not.toContain("remove mark");
  });
  it("states the mark is permanent and caps the note", () => {
    expect(PERMANENT_NOTE).toBe("Marking is permanent and counts this lead in the Qualified step of your funnels. It cannot be undone, it is recorded in the history.");
    expect(NOTE_MAX).toBe(500);
  });
});
