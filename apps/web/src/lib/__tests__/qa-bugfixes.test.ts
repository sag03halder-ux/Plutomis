import { describe, expect, it } from "vitest";
import { docDetailQueryOptions, docSuggestionsEnabled } from "../docs/doc-query";
import { stripLeadingTitleHeading } from "../docs/doc-json";
import { leadFallbackId, mergeById } from "../meeting-links";
import type { DocNode } from "../api/docs-api";

describe("opening /docs/<id> directly", () => {
  it("does not ask for the doc until the workspace id is known (the server answers 400 without the header)", () => {
    expect(docDetailQueryOptions(null, "d1").enabled).toBe(false);
    expect(docDetailQueryOptions("ws1", "d1").enabled).toBe(true);
    expect(docDetailQueryOptions("ws1", "d1").queryKey).toEqual(["docs", "ws1", "detail", "d1"]);
    expect(docSuggestionsEnabled(null, "d1")).toBe(false);
    expect(docSuggestionsEnabled("ws1", "d1")).toBe(true);
  });
});

describe("an imported doc does not show its title twice", () => {
  const h = (level: number, text: string): DocNode => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
  const p = (text: string): DocNode => ({ type: "paragraph", content: [{ type: "text", text }] });
  it("removes a leading level 1 heading equal to the title", () => {
    const doc: DocNode = { type: "doc", content: [h(1, "Outbound  SOP"), p("Step one")] };
    expect(stripLeadingTitleHeading(doc, "outbound sop").content).toEqual([p("Step one")]);
  });
  it("leaves other docs alone", () => {
    const other: DocNode = { type: "doc", content: [h(1, "Different"), p("x")] };
    expect(stripLeadingTitleHeading(other, "Outbound SOP")).toBe(other);
    const level2: DocNode = { type: "doc", content: [h(2, "Outbound SOP"), p("x")] };
    expect(stripLeadingTitleHeading(level2, "Outbound SOP")).toBe(level2);
  });
  it("keeps an empty paragraph when the heading was all there was", () => {
    expect(stripLeadingTitleHeading({ type: "doc", content: [h(1, "Title")] }, "Title").content).toEqual([{ type: "paragraph" }]);
  });
});

describe("meetings and notes by person and by lead", () => {
  it("asks by lead as well when a person is known, but not for a deal or a lead alone", () => {
    expect(leadFallbackId({ personId: "p1", leadId: "l1" })).toBe("l1");
    expect(leadFallbackId({ personId: "p1", leadId: null })).toBeNull();
    expect(leadFallbackId({ personId: null, leadId: "l1" })).toBeNull(); // already asked by lead
    expect(leadFallbackId({ personId: "p1", leadId: "l1", dealId: "d1" })).toBeNull();
  });
  it("shows a booking that has a lead but no person, once", () => {
    const byPerson = [{ id: "b1" }, { id: "b2" }];
    const byLead = [{ id: "b2" }, { id: "b3" }]; // b3: lead_id set, person_id empty
    expect(mergeById(byPerson, byLead).map((b) => b.id)).toEqual(["b1", "b2", "b3"]);
    expect(mergeById(byPerson, undefined).map((b) => b.id)).toEqual(["b1", "b2"]);
  });
});
