/**
 * lib/campaign-lead-scope.ts: the SQL filter the LinkedIn crons now put in their lead query, so leads of paused or deleted campaigns (and ignored
 * leads) can no longer fill the query's LIMIT and starve the active campaign.
 *
 * The SQL must accept exactly the leads `campaignOf` (the resolver) accepts: a lead the SQL lets in but the resolver rejects wastes a place, and
 * a lead the SQL keeps out but the resolver would take is never sent. So every case below is checked both ways: the SQL is evaluated on the
 * lead by a tiny interpreter for the one shape it produces, and compared with campaignOf.
 */
import { describe, expect, it } from "vitest";
import { campaignLeadScope, warnIfStarved } from "../lib/campaign-lead-scope.js";

const A = { id: "camp-A", lead_sheet_id: "sheet-A", name: "A" };
const B = { id: "camp-B", lead_sheet_id: "sheet-B", name: "B" };
const C = { id: "camp-C", lead_sheet_id: "sheet-shared", name: "C" };
const D = { id: "camp-D", lead_sheet_id: "sheet-shared", name: "D" };
const NO_SHEET = { id: "camp-E", lead_sheet_id: null, name: "E" };

/** Evaluates `scope.sql` with `scope.params` on one lead row (only the constructs campaignLeadScope emits). */
function sqlAccepts(scope: { sql: string; params: unknown[] }, lead: Record<string, any>): boolean {
    const params = [...scope.params];
    const col = (name: string) => (lead[name] === undefined ? null : lead[name]);
    let js = scope.sql
        .replace(/\(status IS NULL OR status <> \?\)/, () => {
            const v = JSON.stringify(params.shift());
            return `(col("status") === null || col("status") !== ${v})`;
        })
        .replace(/(\w+) (NOT )?IN \(([?, ]+)\)/g, (_m, c, not, qs) => {
            const vals = JSON.stringify(params.splice(0, qs.split("?").length - 1));
            return `(col("${c}") !== null && ${not ? "!" : ""}${vals}.includes(col("${c}")))`;
        })
        .replace(/(\w+) IS NULL/g, (_m, c) => `col("${c}") === null`)
        .replace(/ AND /g, " && ")
        .replace(/ OR /g, " || ")
        .replace(/^1 = 0$/, "false");
    expect(params).toEqual([]);
    // eslint-disable-next-line no-new-func
    return Boolean(new Function("col", `return ${js};`)(col));
}

function agree(accountCampaigns: any[], inScope: any[], lead: Record<string, any>) {
    const scope = campaignLeadScope(accountCampaigns, inScope);
    const picked = scope.campaignOf(lead);
    expect({ lead, sql: sqlAccepts(scope, lead) }).toEqual({ lead, sql: picked !== null });
    return picked;
}

describe("campaignLeadScope", () => {
    it("has exactly one value for every placeholder", () => {
        for (const [all, inScope] of [[[A, B], [A]], [[A, B, C, D], [A, C]], [[A], [A]], [[NO_SHEET, A], [NO_SHEET]], [[A, B], []]] as any[]) {
            const { sql, params } = campaignLeadScope(all, inScope);
            expect(sql.split("?").length - 1).toBe(params.length);
        }
    });

    it("lets nothing through when no campaign is in scope", () => {
        const scope = campaignLeadScope([A, B], []);
        expect(scope.empty).toBe(true);
        expect(scope.sql).toBe("1 = 0");
        expect(scope.campaignOf({ campaign_id: A.id, lead_sheet_id: A.lead_sheet_id })).toBeNull();
    });

    it("keeps out a paused campaign's leads (the 2026-11-12 case), so they cannot fill the LIMIT", () => {
        // the paused campaign is not among the account's ACTIVE campaigns at all
        expect(agree([A], [A], { id: "l1", campaign_id: "camp-paused", lead_sheet_id: "sheet-paused", status: "profile_viewed" })).toBeNull();
        expect(agree([A], [A], { id: "l2", campaign_id: null, lead_sheet_id: "sheet-paused", status: "profile_viewed" })).toBeNull();
        expect(agree([A], [A], { id: "l3", campaign_id: null, lead_sheet_id: null, status: "accepted" })).toBeNull();
    });

    it("keeps out an ignored lead even of an active campaign", () => {
        expect(agree([A], [A], { id: "l1", campaign_id: A.id, lead_sheet_id: A.lead_sheet_id, status: "ignored" })).toBeNull();
        expect(agree([A], [A], { id: "l2", campaign_id: null, lead_sheet_id: A.lead_sheet_id, status: "ignored" })).toBeNull();
    });

    it("takes an in-scope campaign's lead by its sheet or by its campaign id", () => {
        expect(agree([A, B], [A], { id: "l1", campaign_id: null, lead_sheet_id: "sheet-A", status: "profile_viewed" })).toBe(A);
        expect(agree([A, B], [A], { id: "l2", campaign_id: A.id, lead_sheet_id: "sheet-A", status: null })).toBe(A);
        expect(agree([A, B], [A], { id: "l3", campaign_id: A.id, lead_sheet_id: "sheet-unknown", status: "accepted" })).toBe(A);
        expect(agree([A, NO_SHEET], [NO_SHEET], { id: "l4", campaign_id: NO_SHEET.id, lead_sheet_id: null, status: "accepted" })).toBe(NO_SHEET);
    });

    it("keeps out a lead of an active campaign that is NOT in scope (outside its working hours)", () => {
        expect(agree([A, B], [A], { id: "l1", campaign_id: null, lead_sheet_id: "sheet-B", status: "profile_viewed" })).toBeNull();
        expect(agree([A, B], [A], { id: "l2", campaign_id: B.id, lead_sheet_id: "sheet-B", status: "profile_viewed" })).toBeNull();
    });

    it("follows the sheet first, as the resolver does, when sheet and campaign id disagree", () => {
        // the sheet belongs to out-of-scope B: the lead is B's, even though it carries A's id
        expect(agree([A, B], [A], { id: "l1", campaign_id: A.id, lead_sheet_id: "sheet-B", status: "profile_viewed" })).toBeNull();
        // the sheet belongs to in-scope A: the lead is A's, even though it carries B's id
        expect(agree([A, B], [A], { id: "l2", campaign_id: B.id, lead_sheet_id: "sheet-A", status: "profile_viewed" })).toBe(A);
    });

    it("uses the campaign id when two active campaigns share the sheet, and skips a shared-sheet lead with no campaign id", () => {
        expect(agree([C, D], [C], { id: "l1", campaign_id: C.id, lead_sheet_id: "sheet-shared", status: "accepted" })).toBe(C);
        expect(agree([C, D], [C], { id: "l2", campaign_id: D.id, lead_sheet_id: "sheet-shared", status: "accepted" })).toBeNull();
        expect(agree([C, D], [C, D], { id: "l3", campaign_id: D.id, lead_sheet_id: "sheet-shared", status: "accepted" })).toBe(D);
        expect(agree([C, D], [C, D], { id: "l4", campaign_id: null, lead_sheet_id: "sheet-shared", status: "accepted" })).toBeNull();
    });

    it("returns the raw campaign row the cron passed in (its message template, working hours, follow-ups)", () => {
        const raw = { ...A, message_template: "Hi {{first_name}}", working_hours: null };
        const scope = campaignLeadScope([raw, B], [raw]);
        expect(scope.campaignOf({ campaign_id: null, lead_sheet_id: "sheet-A" })).toBe(raw);
    });
});

describe("warnIfStarved", () => {
    it("warns only when the query returned leads and none could be used", () => {
        const log = { warn: (..._a: any[]) => undefined };
        const calls: any[] = [];
        log.warn = (...a: any[]) => void calls.push(a);
        warnIfStarved(log, "T", "acc", 0, 0);
        warnIfStarved(log, "T", "acc", 5, 1);
        expect(calls).toEqual([]);
        warnIfStarved(log, "T", "acc", 20, 0);
        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toEqual({ account_id: "acc", returned: 20 });
    });
});
