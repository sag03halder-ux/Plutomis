import { describe, expect, it } from "vitest";
import { classifyImportRows, importGate, rowName } from "../lib/import-preview.js";
import { collectStrings, matchingSteps, normalizeMessage } from "../lib/template-match.js";

const u = (s: string) => `https://www.linkedin.com/in/${s}`;
const r = (slug: string, name = "Ada") => ({ profile_url: u(slug), name });
const none = { inList: new Set<string>(), inOtherLists: new Map<string, string[]>() };

describe("classifyImportRows", () => {
    it("counts new rows and rejects bad URLs, missing names and duplicates in the order the real import checks them", () => {
        const out = classifyImportRows({
            rows: [r("a"), r("A"), r("b", ""), { profile_url: "", name: "x" }, { profile_url: "https://x.com/y", name: "x" }, r("c"), r("old")],
            inList: new Set(["old"]),
            inOtherLists: new Map([["c", ["sheet-2"]]]),
        });
        expect(out).toMatchObject({ total: 7, new_count: 2, duplicate_in_file: 1, duplicate_in_list: 1, invalid: 3, missing_name: 1, in_other_lists: 1, other_list_rows: [5], other_lists: [{ id: "sheet-2", count: 1 }] });
        expect(out.rejected.map((x) => [x.index, x.reason])).toEqual([[1, "duplicate_in_file"], [2, "missing_name"], [3, "missing_url"], [4, "not_linkedin_profile"], [6, "duplicate_in_list"]]);
        expect(out.new_rows).toEqual([0, 5]);
    });

    it("reads Sales Navigator lead URLs and compares profile ids without regard to case", () => {
        const out = classifyImportRows({ rows: [{ profile_url: "https://www.linkedin.com/sales/lead/ACwAAB123,NAME_SEARCH,x", name: "S" }], inList: new Set(["acwaab123"]), inOtherLists: new Map() });
        expect(out.duplicate_in_list).toBe(1);
    });

    it("uses first and last name only when the file has no full-name column", () => {
        expect(rowName({ first_name: "Ada", last_name: "Lovelace" }, false)).toBe("Ada Lovelace");
        expect(rowName({ name: "", first_name: "Ada" }, true)).toBe("");
        const out = classifyImportRows({ rows: [{ profile_url: u("z"), first_name: "Ada", last_name: "L" }], ...none });
        expect(out.new_count).toBe(1);
    });

    it("an empty file has nothing", () => {
        expect(classifyImportRows({ rows: [], ...none })).toMatchObject({ total: 0, new_count: 0, invalid: 0 });
    });
});

describe("importGate", () => {
    it("only an active campaign needs a confirmation", () => {
        const g = importGate([{ id: "1", name: "A", status: "active" }, { id: "2", name: "B", status: "paused" }]);
        expect(g.blocks_without_confirmation).toBe(true);
        expect(g.running.map((c) => c.id)).toEqual(["1"]);
        expect(importGate([{ id: "2", name: "B", status: "paused" }]).blocks_without_confirmation).toBe(false);
    });
});

describe("template text matching", () => {
    it("normalizes markup, entities and spacing", () => {
        expect(normalizeMessage("<p>Hi&nbsp;{{first_name}},</p><p>Loved   your post</p>")).toBe("Hi {{first_name}}, Loved your post");
        expect(normalizeMessage(null)).toBe("");
    });
    it("collects strings out of stored JSON", () => {
        expect(collectStrings('[{"message":"one","delay":2},{"message":"two"}]').sort()).toEqual(["one", "two"]);
        expect(collectStrings("plain text")).toEqual(["plain text"]);
        expect(collectStrings("[not json")).toEqual(["[not json"]);
    });
    it("finds the steps whose text equals the template text", () => {
        const campaign = {
            message_template: "Hi {{first_name}}, loved your post",
            follow_up_messages: JSON.stringify([{ message: "<p>Following up</p>" }, { message: "Something else" }]),
            inmail_body: null,
        };
        expect(matchingSteps(campaign, "Hi {{first_name}},  loved your post")).toEqual(["connection_note"]);
        expect(matchingSteps(campaign, "Following up")).toEqual(["follow_up"]);
        expect(matchingSteps(campaign, "Following")).toEqual([]);
        expect(matchingSteps(campaign, "hi")).toEqual([]);
    });
});
