import { describe, expect, it } from "vitest";
import { coverage, filterTemplates, groupTemplates, leadToSample, senderToSample, STARTERS } from "../library-model";
import { checkTemplate } from "@/lib/template-variables";

const t = (id: string, type: string, name: string, message = "m") => ({ id, $id: id, type, name, message }) as any;

describe("library model", () => {
  it("groups by purpose in a fixed order and drops empty groups", () => {
    const g = groupTemplates([t("1", "email", "E"), t("2", "connection_request", "C"), t("3", "sales", "S"), t("4", "weird", "W")]);
    expect(g.map((x) => [x.label, x.items.map((i) => i.id)])).toEqual([["Connection notes", ["2"]], ["Follow-ups", ["3"]], ["Email", ["1"]], ["Other", ["4"]]]);
  });
  it("filters by text and type", () => {
    const list = [t("1", "email", "Alpha", "hello"), t("2", "follow_up", "Beta", "world")];
    expect(filterTemplates(list, "wor", "all").map((x) => x.id)).toEqual(["2"]);
    expect(filterTemplates(list, "", "email").map((x) => x.id)).toEqual(["1"]);
  });
  it("builds samples from the wire shape", () => {
    expect(leadToSample({ name: "Esha Shah", first_name: "Esha", current_company: "Acme", location: " " })).toMatchObject({ firstName: "Esha", fullName: "Esha Shah", company: "Acme", location: undefined });
    expect(senderToSample({ account_name: "Sam Lee", first_name: "Sam" })).toMatchObject({ firstName: "Sam", fullName: "Sam Lee" });
    expect(senderToSample(null)).toEqual({});
  });
  it("counts people with no value for a variable", () => {
    const people = [{ firstName: "A", location: "X" }, { firstName: "B" }, { firstName: "C" }];
    expect(coverage("Hi {{first_name}} from {{location}}", people, {})).toEqual([{ token: "{{location}}", empty: 2, of: 3 }]);
    expect(coverage("x", [], {})).toEqual([]);
  });
  it("the starter templates pass their own checks", () => {
    for (const s of STARTERS) expect(checkTemplate({ message: s.message, type: s.type })).toEqual([]);
  });
});
