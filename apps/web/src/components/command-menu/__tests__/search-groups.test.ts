import { describe, expect, it } from "vitest";
import type { SearchGroup, SearchResult } from "@/lib/api/files-api";
import { groupsForMenu, looksLikeName, personNote, PEOPLE_GROUP } from "../search-groups";

const res = (type: string, id: string, title: string, score: number, extra: Partial<SearchResult> = {}): SearchResult => ({
  type,
  id,
  title,
  snippet: null,
  tags: null,
  href: `/x/${id}`,
  updated_at: null,
  score,
  ...extra,
});
const group = (type: string, label: string, results: SearchResult[], total = results.length): SearchGroup => ({ type, label, total, results });

describe("looksLikeName", () => {
  it("accepts names and short job-title style phrases, accents included", () => {
    for (const q of ["Ada", "ada lovelace", "José Álvarez", "O'Brien", "Anne-Marie", "Head of Growth", "Dr. Who"]) expect(looksLikeName(q), q).toBe(true);
  });
  it("rejects emails, addresses, codes and long sentences", () => {
    for (const q of ["ada@acme.io", "https://linkedin.com/in/ada", "linkedin.com/in/ada-lovelace", "ada-lovelace-1a2b3c", "q4 2026", "", "   ", "one two three four five", "a/b"]) expect(looksLikeName(q), q).toBe(false);
  });
});

describe("groupsForMenu", () => {
  const people = group("person", "People", [res("person", "p1", "Ada Lovelace", 4.5, { meta: { campaigns: 2, leads: 2 } })]);
  const leads = group("lead", "Leads", [res("lead", "l1", "Solo Lead", 4.2)]);
  const campaigns = group("campaign", "Campaigns", [res("campaign", "c1", "Ada outreach", 3.9)]);

  it("merges people and leads into one People group, best match first", () => {
    const out = groupsForMenu([people, leads, campaigns], "ada");
    expect(out.map((g) => g.type)).toEqual([PEOPLE_GROUP, "campaign"]);
    expect(out[0]!.label).toBe("People");
    expect(out[0]!.results.map((r) => r.id)).toEqual(["p1", "l1"]);
    expect(out[0]!.total).toBe(2);
  });
  it("puts People first for a name and last for an email or a code", () => {
    expect(groupsForMenu([people, campaigns], "Ada Lovelace")[0]!.type).toBe(PEOPLE_GROUP);
    expect(groupsForMenu([people, campaigns], "ada@acme.io").map((g) => g.type)).toEqual(["campaign", PEOPLE_GROUP]);
  });
  it("keeps the type of each result so Enter opens its own href", () => {
    const [g] = groupsForMenu([people, leads], "ada");
    expect(g!.results.map((r) => r.href)).toEqual(["/x/p1", "/x/l1"]);
  });
  it("caps the merged group, and passes other groups through when there are no people", () => {
    const many = group("lead", "Leads", Array.from({ length: 10 }, (_, i) => res("lead", `l${i}`, `Lead ${i}`, 3 - i / 100)));
    expect(groupsForMenu([many], "lead")[0]!.results).toHaveLength(6);
    expect(groupsForMenu([campaigns], "x")).toEqual([campaigns]);
    expect(groupsForMenu([], "x")).toEqual([]);
  });
});

describe("personNote", () => {
  it("shows how many campaigns a person is in when it is more than one", () => {
    expect(personNote(res("person", "p", "A", 1, { meta: { campaigns: 2, leads: 3 } }))).toBe("in 2 campaigns");
    expect(personNote(res("person", "p", "A", 1, { meta: { campaigns: 1, leads: 1 } }))).toBeNull();
    expect(personNote(res("person", "p", "A", 1))).toBeNull();
    expect(personNote(res("lead", "l", "A", 1, { meta: { campaigns: 5, leads: 5 } }))).toBeNull();
  });
});
