import { describe, expect, it } from "vitest";
import { foldEvents } from "../Timeline";
import { describeEvent, propertyValueText, linkedinProfileUrl } from "../crm-format";
import { totalsText } from "../DealsBoard";
import type { Deal, PropertyDefinition, TimelineEvent } from "@/lib/api/crm-api";

const ev = (id: string, action: string, at: string, actor = "u1"): TimelineEvent => ({ id, derived: false, actor_type: "user", actor_id: actor, action, occurred_at: at, payload: null, source: "crm" });

describe("foldEvents", () => {
  it("folds consecutive same-actor same-action events on one day and keeps others apart", () => {
    const groups = foldEvents([
      ev("1", "property_changed", "2026-10-30T12:00:00Z"),
      ev("2", "property_changed", "2026-10-30T11:00:00Z"),
      ev("3", "property_changed", "2026-10-30T10:00:00Z"),
      ev("4", "updated", "2026-10-30T09:00:00Z"),
      ev("5", "property_changed", "2026-10-30T08:00:00Z"),
      ev("6", "property_changed", "2026-10-30T07:30:00Z", "u2"),
    ]);
    expect(groups.map((g) => g.events.length)).toEqual([3, 1, 1, 1]);
  });
});

const select: PropertyDefinition = { id: "d", object_type: "person", key: "seg", label: "Segment", data_type: "select", is_multi: false, is_system: false, agent_writable: false, sort: 1, options: [{ id: "o1", label: "SMB", color: null, sort: 1 }] };

describe("propertyValueText", () => {
  it("shows option labels, yes/no and Empty", () => {
    expect(propertyValueText(select, "o1")).toBe("SMB");
    expect(propertyValueText(select, "gone")).toBe("Removed option");
    expect(propertyValueText({ ...select, data_type: "boolean" }, true)).toBe("Yes");
    expect(propertyValueText(select, null)).toBe("Empty");
  });
});

describe("describeEvent", () => {
  it("describes a property change with option labels and a derived campaign step in plain words", () => {
    const e = { ...ev("1", "property_changed", "2026-10-30T12:00:00Z"), payload: { property_id: "d", label: "Segment", before: null, after: "o1" } };
    expect(describeEvent(e, [select], () => "Sam")).toEqual({ title: "Changed Segment", detail: "Empty to SMB" });
    const d = { ...ev("2", "linkedin_connection_sent", "2026-10-30T12:00:00Z"), payload: { campaign_name: "Q4" } };
    expect(describeEvent(d, [], () => "")).toEqual({ title: "Connection request sent", detail: "Q4" });
  });
});

describe("totalsText", () => {
  const d = (value: number | null, currency: string) => ({ value, currency }) as Deal;
  it("sums per currency and never mixes them", () => {
    expect(totalsText([d(1000, "USD"), d(500, "USD"), d(200, "EUR"), d(null, "USD")])).toMatch(/\$1,500.*\+.*200/);
    expect(totalsText([])).toBe("No value");
  });
});

describe("linkedinProfileUrl", () => {
  it("prefers a LinkedIn profile url and builds one from the slug identifier", () => {
    expect(linkedinProfileUrl({ profile_url: "https://www.linkedin.com/in/jane", identifiers: [] })).toBe("https://www.linkedin.com/in/jane");
    expect(linkedinProfileUrl({ profile_url: "javascript:alert(1)", identifiers: [{ kind: "linkedin_slug", value: "jane-doe" }] })).toBe("https://www.linkedin.com/in/jane-doe");
    expect(linkedinProfileUrl({ profile_url: null, identifiers: [] })).toBeNull();
  });
});
