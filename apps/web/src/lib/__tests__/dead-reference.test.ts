import { describe, expect, it } from "vitest";
import { isDeadReference } from "../dead-reference";

describe("isDeadReference", () => {
  it("is dead when the loaded list does not hold the id", () => {
    expect(isDeadReference("gone", ["a", "b"], true)).toBe(true);
  });
  it("is alive when the loaded list holds the id", () => {
    expect(isDeadReference("a", ["a", "b"], true)).toBe(false);
  });
  it("is never dead before the list has loaded", () => {
    expect(isDeadReference("gone", [], false)).toBe(false);
  });
  it("has nothing to be dead when there is no id", () => {
    expect(isDeadReference(null, ["a"], true)).toBe(false);
    expect(isDeadReference(undefined, ["a"], true)).toBe(false);
    expect(isDeadReference("", ["a"], true)).toBe(false);
  });
  it("accepts a Set", () => {
    expect(isDeadReference("a", new Set(["a"]), true)).toBe(false);
  });
});

import { deadDealRefs } from "../dead-reference";

describe("deadDealRefs", () => {
  const deal = { person_id: "p1", person_name: null, company_id: "c1", company_name: "Acme", owner_user_id: "u1" };
  const same = { personId: "p1", companyId: "c1", ownerId: "u1" };

  it("finds a deleted person (no name came back) and an owner who left", () => {
    expect(deadDealRefs(deal, same, ["u2"], true)).toEqual({ person: true, company: false, owner: true });
  });
  it("does not call the owner dead while the member list is not loaded", () => {
    expect(deadDealRefs(deal, same, [], false).owner).toBe(false);
  });
  it("stops reporting a reference once the person picked another or cleared it", () => {
    expect(deadDealRefs(deal, { personId: "p9", companyId: "c1", ownerId: null }, ["u2"], true)).toEqual({ person: false, company: false, owner: false });
  });
  it("has nothing dead on a new deal", () => {
    expect(deadDealRefs(null, same, ["u2"], true)).toEqual({ person: false, company: false, owner: false });
  });
  it("keeps a live owner", () => {
    expect(deadDealRefs({ ...deal, person_name: "Pat" }, same, ["u1"], true)).toEqual({ person: false, company: false, owner: false });
  });
});
