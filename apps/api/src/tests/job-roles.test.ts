import { describe, expect, it } from "vitest";
import { likePattern, normalizeRoleTitle, roleKey } from "../lib/job-roles.js";

describe("roleKey", () => {
    it("makes spellings of one role the same key", () => {
        const keys = ["Head of Sales", "head  of sales", " Head of Sales. ", "HEAD OF SALES", "Head-of Sales"].map(roleKey);
        expect(new Set(keys).size).toBe(1);
        expect(roleKey("Sales & Marketing Manager")).toBe(roleKey("Sales and Marketing Manager"));
        expect(roleKey("Responsable Développement")).toBe("responsable developpement");
        expect(roleKey("C++ Developer")).toBe("c++ developer");
    });
});

describe("normalizeRoleTitle", () => {
    it("accepts ordinary role names and tidies the case of all-lowercase and all-uppercase ones", () => {
        expect(normalizeRoleTitle("head of sales")).toEqual({ title: "Head of Sales", key: "head of sales" });
        expect(normalizeRoleTitle("GROWTH MARKETING MANAGER")).toEqual({ title: "Growth Marketing Manager", key: "growth marketing manager" });
        expect(normalizeRoleTitle("SDR TEAM LEAD")?.title).toBe("SDR Team Lead");
        expect(normalizeRoleTitle("VP of Sales, EMEA")?.title).toBe("VP of Sales, EMEA");           // mixed case is left as written
        expect(normalizeRoleTitle("  Lead  Generation   Specialist. ")?.title).toBe("Lead Generation Specialist");
        expect(normalizeRoleTitle("Sales & Marketing Manager (EMEA)")?.title).toBe("Sales & Marketing Manager (EMEA)");
        expect(normalizeRoleTitle("Directeur Développement")?.title).toBe("Directeur Développement");
    });
    it("refuses what is not a role name", () => {
        for (const bad of [null, undefined, 42, "", "a", "x".repeat(81), "one two three four five six seven eight nine ten eleven", "visit www.spam.com now", "email me@x.io", "https://x.io/jobs",
            "<script>alert(1)</script>", "12345 67890", "aaaaaaaaa", "Sales\u0000Rep", "!!!", "$$$ Rep $$$", "Rep; DROP TABLE job_roles"]) {
            expect(normalizeRoleTitle(bad), String(bad)).toBeNull();
        }
    });
});

describe("likePattern", () => {
    it("escapes wildcard characters so a search cannot match everything", () => {
        expect(likePattern("100%_off", "prefix")).toBe("100\\%\\_off%");
        expect(likePattern("sales", "contains")).toBe("%sales%");
    });
});
