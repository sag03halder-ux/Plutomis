/**
 * People filters "lists" (lead sheets) and "campaign status": the SQL each state builds, the validation, that the People
 * list, the Outreach list, the counters and the CSV use the SAME conditions, the picker endpoint and the routes. The
 * database is a recorder here; the numbers against real data are in lead-scope-realdb.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../services/search-sources.service.js", () => ({ indexPerson: vi.fn(), indexCompany: vi.fn() }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));

import { CAMPAIGN_STATES, campaignStateCaseSql, campaignStateSql, resolveLeadScope } from "../services/crm/lead-scope.js";
import { clearListOptionsCache, listOptions, MAX_LIST_OPTIONS, OPTIONS_TTL_MS } from "../services/crm/list-options.service.js";
import { exportOutreach, listOutreach, outreachSummary } from "../services/crm/outreach.service.js";
import { listCompanies, listPeople } from "../services/crm/people.service.js";
import { createView } from "../services/crm/tags-views.service.js";
import crmRoutes from "../routes/crm/index.js";

const admin = { workspaceId: "ws-1", userId: "u-1", role: "admin" };
const member = { workspaceId: "ws-1", userId: "u-2", role: "member" };

/** Scripted database: which campaigns and lead sheets exist in ws-1. */
const script = (o: { campaigns?: Record<string, string | null>; sheets?: string[] } = {}) => {
    mocks.query.mockImplementation(async (sql: string, params: any[] = []) => {
        if (sql.includes("FROM campaigns WHERE id = ?")) return params[1] === "ws-1" && o.campaigns && params[0] in o.campaigns ? [{ id: params[0], lead_sheet_id: o.campaigns[params[0]] }] : [];
        if (sql.includes("FROM lead_sheets WHERE workspace_id = ? AND id IN")) return params[0] === "ws-1" ? params.slice(1).filter((id) => o.sheets?.includes(id)).map((id) => ({ id })) : [];
        if (sql.includes("COUNT(DISTINCT")) return [{ n: 0, leads: 0, people: 0, unlinked: 0 }];
        return [];
    });
};
const sqls = () => mocks.query.mock.calls.map(([sql, params]) => ({ sql: String(sql), params: (params ?? []) as any[] }));
const find = (needle: string) => sqls().find((c) => c.sql.includes(needle))!;

beforeEach(() => {
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.query.mockResolvedValue([]);
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.queryOne.mockResolvedValue(null);
    clearListOptionsCache();
});

describe("campaign state SQL", () => {
    it("is built from fixed text: workspace-scoped campaign lookups by sheet and by campaign_id, status 'active' only for active", () => {
        const active = campaignStateSql("active");
        expect(active).toContain("cs.workspace_id = l.workspace_id AND cs.lead_sheet_id = l.lead_sheet_id AND cs.status = 'active'");
        expect(active).toContain("cs.workspace_id = l.workspace_id AND cs.id = l.campaign_id AND cs.status = 'active'");
        expect(active).not.toContain("?");
        const notActive = campaignStateSql("not_active");
        expect(notActive).toContain("NOT (");
        expect(notActive.match(/cs\.status = 'active'/g)).toHaveLength(2); // only inside the NOT
        const none = campaignStateSql("no_campaign");
        expect(none).toContain("l.lead_sheet_id <> ''");
        expect(none).not.toContain("cs.status");
        expect(none).toContain("NOT (");
    });
    it("works on another alias and the CASE names the three states in order", () => {
        expect(campaignStateSql("active", "x")).toContain("= x.lead_sheet_id");
        expect(campaignStateSql("active", "x")).not.toContain("l.lead_sheet_id");
        const c = campaignStateCaseSql("l");
        expect(c.indexOf("THEN 'active'")).toBeLessThan(c.indexOf("THEN 'not_active'"));
        expect(c.indexOf("THEN 'not_active'")).toBeLessThan(c.indexOf("THEN 'no_campaign'"));
        expect(CAMPAIGN_STATES).toEqual(["active", "not_active", "no_campaign"]);
    });
});

describe("resolveLeadScope", () => {
    it("nothing asked, nothing queried", async () => {
        const s = await resolveLeadScope(admin, {});
        expect(s).toEqual({ conditions: [], params: [] });
        expect(mocks.query).not.toHaveBeenCalled();
    });
    it("looks every sheet up in the workspace and orders conditions and params the same way", async () => {
        script({ campaigns: { "c-1": "sheet-c" }, sheets: ["s-1", "s-2"] });
        const s = await resolveLeadScope(admin, { campaign_id: "c-1", lead_sheet_ids: ["s-1", "s-2", "s-1"], campaign_state: "active" });
        expect(find("FROM lead_sheets").params).toEqual(["ws-1", "s-1", "s-2"]); // de-duplicated
        expect(s.conditions).toHaveLength(3);
        expect(s.conditions[0]).toBe("l.lead_sheet_id = ?");
        expect(s.conditions[1]).toBe("l.lead_sheet_id IN (?,?)");
        expect(s.conditions[2]).toBe(campaignStateSql("active"));
        expect(s.params).toEqual(["sheet-c", "s-1", "s-2"]);
    });
    it("a foreign sheet and a missing sheet are the same 404; one bad id among good ones fails the request", async () => {
        script({ sheets: ["s-1"] });
        await expect(resolveLeadScope(admin, { lead_sheet_ids: ["other-workspace"] })).rejects.toMatchObject({ status: 404, code: "not_found", message: "Lead sheet not found" });
        await expect(resolveLeadScope(admin, { lead_sheet_ids: ["nope"] })).rejects.toMatchObject({ status: 404, message: "Lead sheet not found" });
        await expect(resolveLeadScope(admin, { lead_sheet_ids: ["s-1", "nope"] })).rejects.toMatchObject({ status: 404 });
        expect(find("FROM lead_sheets").params[0]).toBe("ws-1");
    });
    it("more than 20 lists and an unknown state are 400 before anything is queried", async () => {
        await expect(resolveLeadScope(admin, { lead_sheet_ids: Array.from({ length: 21 }, (_, i) => `s${i}`) })).rejects.toMatchObject({ status: 400 });
        await expect(resolveLeadScope(admin, { campaign_state: "paused; DROP TABLE leads" })).rejects.toMatchObject({ status: 400 });
        expect(mocks.query).not.toHaveBeenCalled();
    });
    it("sheet ids go in as parameters, never into the SQL text", async () => {
        script({ sheets: ["x') OR 1=1 --"] });
        const s = await resolveLeadScope(admin, { lead_sheet_ids: ["x') OR 1=1 --"] });
        expect(s.conditions.join(" ")).not.toContain("OR 1=1");
        expect(s.params).toEqual(["x') OR 1=1 --"]);
    });
});

describe("one scope for every surface", () => {
    const filters = { campaign_id: "c-1", lead_sheet_ids: ["s-1"], campaign_state: "not_active" as const };
    const ok = () => script({ campaigns: { "c-1": null }, sheets: ["s-1"] });

    it("the Outreach list, the counters and the CSV carry identical lead conditions in identical order", async () => {
        ok();
        const state = campaignStateSql("not_active");
        await listOutreach(admin, { filters });
        await outreachSummary(admin, { filters });
        await exportOutreach(admin, { filters });
        const used = sqls().filter((c) => c.sql.includes("FROM leads l LEFT JOIN people p"));
        expect(used.length).toBeGreaterThanOrEqual(5);
        for (const c of used) {
            expect(c.sql).toContain(`l.campaign_id = ? AND l.lead_sheet_id IN (?) AND ${state}`);
            expect(c.params.slice(0, 3)).toEqual(["ws-1", "c-1", "s-1"]);
        }
    });

    it("the Outreach counters ignore the search box but keep the new filters", async () => {
        ok();
        await outreachSummary(admin, { filters: { ...filters, q: "jane" } });
        const c = sqls().filter((x) => x.sql.includes("FROM leads l LEFT JOIN people p"));
        expect(c.length).toBeGreaterThan(0);
        for (const x of c) {
            expect(x.sql).not.toContain("LIKE");
            expect(x.sql).toContain(campaignStateSql("not_active"));
        }
    });

    it("the per-person lead summaries of the page are narrowed by the same conditions", async () => {
        ok();
        mocks.query.mockImplementation(async (sql: string, params: any[] = []) => {
            if (sql.includes("FROM campaigns WHERE id = ?")) return [{ id: "c-1", lead_sheet_id: null }];
            if (sql.includes("FROM lead_sheets WHERE workspace_id = ? AND id IN")) return [{ id: "s-1" }];
            if (sql.includes("GROUP BY gid")) return [{ gid: "p1", person_id: "p1", lead_id: "l1", sk: 1 }];
            if (sql.includes("COUNT(DISTINCT")) return [{ n: 1 }];
            return [];
        });
        await listOutreach(admin, { filters });
        const summaries = find("FROM leads l LEFT JOIN lead_scores");
        expect(summaries.sql).toContain("l.campaign_id = ? AND l.lead_sheet_id IN (?)");
        expect(summaries.sql).toContain(campaignStateSql("not_active"));
        expect(summaries.params.slice(-2)).toEqual(["c-1", "s-1"]);
    });

    it("the plain People list gets lists and campaign status as ONE extra EXISTS on a single lead; its own campaign and status filters are untouched", async () => {
        ok();
        await listPeople(admin, { filters: { lead_sheet_ids: ["s-1"], campaign_state: "not_active" } });
        const count = find("COUNT(*) AS n FROM people");
        expect(count.sql.match(/FROM leads l WHERE/g)).toHaveLength(1);
        expect(count.sql).toContain(`l.person_id = p.id AND l.lead_sheet_id IN (?) AND ${campaignStateSql("not_active")})`);
        expect(count.params).toEqual(["ws-1", "s-1"]);
        // the campaign filter of All people follows the same rule as the Outreach rail: a campaign with a lead sheet is the leads IN
        // that sheet (sheet imports leave leads.campaign_id empty); the status filter stays its own EXISTS
        mocks.query.mockClear();
        script({ campaigns: { "c-sheet": "sheet-x" } });
        await listPeople(admin, { filters: { campaign_id: "c-sheet", outreach_status: ["replied"] } });
        const withSheet = find("COUNT(*) AS n FROM people");
        expect(withSheet.sql.match(/FROM leads l WHERE l\.workspace_id = p\.workspace_id AND l\.person_id = p\.id AND l\.lead_sheet_id = \?\)/g)).toHaveLength(1);
        expect(withSheet.sql).not.toContain("l.campaign_id = ?");
        expect(withSheet.sql).toContain("COALESCE(l.status, 'pending') IN (?)");
        expect(withSheet.params).toEqual(["ws-1", "replied", "sheet-x"]);
        // a campaign without a lead sheet is leads.campaign_id = it
        mocks.query.mockClear();
        script({ campaigns: { "c-plain": null } });
        await listPeople(admin, { filters: { campaign_id: "c-plain" } });
        const plain = find("COUNT(*) AS n FROM people");
        expect(plain.sql).toContain("l.person_id = p.id AND l.campaign_id = ?)");
        expect(plain.params).toEqual(["ws-1", "c-plain"]);
        // a campaign and a lead sheet are AND-ed on the same lead, in one EXISTS
        mocks.query.mockClear();
        script({ campaigns: { "c-plain": null }, sheets: ["s-1"] });
        await listPeople(admin, { filters: { campaign_id: "c-plain", lead_sheet_ids: ["s-1"] } });
        const both = find("COUNT(*) AS n FROM people");
        expect(both.sql.match(/FROM leads l WHERE/g)).toHaveLength(1);
        expect(both.sql).toContain("l.campaign_id = ? AND l.lead_sheet_id IN (?))");
        expect(both.params).toEqual(["ws-1", "c-plain", "s-1"]);
        // a campaign of another workspace is the shared 404
        mocks.query.mockClear();
        script({ campaigns: {} });
        await expect(listPeople(admin, { filters: { campaign_id: "foreign" } })).rejects.toMatchObject({ status: 404 });
        // nothing asked for the new filters, nothing added
        mocks.query.mockClear();
        await listPeople(admin, {});
        expect(find("COUNT(*) AS n FROM people").sql).not.toContain("lead_sheet_id");
    });

    it("each state alone", async () => {
        for (const st of CAMPAIGN_STATES) {
            mocks.query.mockClear();
            await outreachSummary(admin, { filters: { campaign_state: st } });
            expect(find("GROUP BY 1").sql).toContain(campaignStateSql(st));
            expect(find("GROUP BY 1").params).toEqual(["ws-1"]);
        }
    });

    it("lead filters on companies are a 400, never silently ignored", async () => {
        await expect(listCompanies(admin, { filters: { campaign_id: "c-1" } })).rejects.toMatchObject({ status: 400 });
        await expect(listCompanies(admin, { filters: { lead_sheet_ids: ["s-1"] } })).rejects.toMatchObject({ status: 400 });
        await expect(listCompanies(admin, { filters: { campaign_state: "active" } })).rejects.toMatchObject({ status: 400 });
    });

    it("hidden people stay hidden from members under the new filters", async () => {
        ok();
        await outreachSummary(member, { filters });
        expect(sqls().filter((c) => c.sql.includes("FROM leads l LEFT JOIN people p")).every((c) => c.sql.includes("(p.id IS NULL OR p.hidden = 0)"))).toBe(true);
    });
});

describe("saved views", () => {
    it("store the new filters as given, and a view's filters are used under the explicit ones", async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("COUNT(*) AS n FROM saved_views")) return [{ n: 0 }];
            return [];
        });
        const filters = { lead_sheet_ids: ["s-1", "s-2"], campaign_state: "active" };
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("COUNT(*) AS n FROM saved_views")) return [{ n: 0 }];
            if (sql.includes("FROM saved_views WHERE id = ?"))
                return [{ id: "v1", workspace_id: "ws-1", object_type: "person", name: "V", visibility: "workspace", owner_user_id: "u-1", filters_json: JSON.stringify(filters), columns_json: null, sort_json: null }];
            if (sql.includes("FROM lead_sheets WHERE workspace_id = ? AND id IN")) return [{ id: "s-1" }, { id: "s-2" }];
            return [];
        });
        await createView(admin, { object_type: "person", name: "V", filters });
        const insert = mocks.execute.mock.calls.find(([sql]) => String(sql).startsWith("INSERT INTO saved_views"))!;
        expect(JSON.parse(insert[1][6])).toEqual(filters);
        // using the view: its filters apply
        await outreachSummary(admin, { view_id: "v1" });
        expect(find("GROUP BY 1").sql).toContain(campaignStateSql("active"));
        expect(find("GROUP BY 1").params).toEqual(["ws-1", "s-1", "s-2"]);
        // an explicit filter overrides the view's value for that key
        mocks.query.mockClear();
        await outreachSummary(admin, { view_id: "v1", filters: { campaign_state: "no_campaign" } });
        expect(find("GROUP BY 1").sql).toContain(campaignStateSql("no_campaign"));
        expect(find("GROUP BY 1").sql).not.toContain("cs.status = 'active') ");
    });
});

describe("list-options", () => {
    const sheets = [{ id: "s-a", name: "Alpha" }, { id: "s-b", name: "Beta" }, { id: "s-c", name: "Gamma" }, { id: "s-d", name: "" }];
    const campaigns = [
        { id: "c1", name: "One", status: "draft", lead_sheet_id: "s-a", updated_at: new Date("2026-10-01") },
        { id: "c2", name: "Two", status: "active", lead_sheet_id: "s-a", updated_at: new Date("2026-09-01") },
        { id: "c3", name: "Three", status: "paused", lead_sheet_id: "s-b", updated_at: new Date("2026-10-02") },
        { id: "c4", name: "No sheet", status: "active", lead_sheet_id: null, updated_at: new Date("2026-10-02") },
    ];
    const db = () =>
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM lead_sheets")) return sheets;
            if (sql.includes("FROM campaigns WHERE workspace_id = ?")) return campaigns;
            if (sql.includes("GROUP BY lead_sheet_id")) return [{ lead_sheet_id: "s-a", n: "1240" }, { lead_sheet_id: "s-c", n: 7 }];
            if (sql.includes("GROUP BY campaign_id")) return [{ campaign_id: "c4", n: "12" }, { campaign_id: "c1", n: 99 }];
            if (sql.includes("GROUP BY st")) return [{ st: "active", leads: "1240" }, { st: "no_campaign", leads: 7 }, { st: null, leads: 3 }];
            return [];
        });

    it("lists the sheets with lead counts, attached campaigns (active one first) and the list's own state", async () => {
        db();
        const o = await listOptions(admin);
        expect(o.lists.map((l) => [l.id, l.lead_count, l.state])).toEqual([["s-a", 1240, "active"], ["s-b", 0, "not_active"], ["s-c", 7, "no_campaign"], ["s-d", 0, "no_campaign"]]);
        expect(o.lists[0]!.campaign).toEqual({ id: "c2", name: "Two", status: "active" });
        expect(o.lists[0]!.campaigns.map((c) => c.id)).toEqual(["c2", "c1"]);
        expect(o.lists[2]!.campaign).toBeNull();
        expect(o.lists[3]!.name).toBe("Untitled list");
        expect(o.states).toEqual({ active: { leads: 1240 }, not_active: { leads: 0 }, no_campaign: { leads: 7 } });
        expect(o.truncated).toBe(false);
    });

    it("also lists EVERY campaign with its status and lead count: a campaign with a sheet counts the sheet's leads, one without counts leads.campaign_id", async () => {
        db();
        const o = await listOptions(admin);
        expect(o.campaigns).toEqual([
            { id: "c4", name: "No sheet", status: "active", lead_sheet_id: null, lead_count: 12 },
            { id: "c3", name: "Three", status: "paused", lead_sheet_id: "s-b", lead_count: 0 },
            { id: "c2", name: "Two", status: "active", lead_sheet_id: "s-a", lead_count: 1240 },
            { id: "c1", name: "One", status: "draft", lead_sheet_id: "s-a", lead_count: 1240 },
        ].sort((a, b) => a.name.localeCompare(b.name)));
        expect(find("GROUP BY campaign_id").params).toEqual(["ws-1"]);
    });

    it("every statement is workspace-scoped; members count through the people join and never hidden people, admins skip it", async () => {
        db();
        await listOptions(admin);
        for (const c of sqls()) expect(c.params[0]).toBe("ws-1");
        expect(find("GROUP BY st").sql).not.toContain("people");
        clearListOptionsCache();
        mocks.query.mockClear();
        db();
        await listOptions(member);
        expect(find("GROUP BY st").sql).toContain("(p.id IS NULL OR p.hidden = 0)");
    });

    it("is cached per workspace and role class for a short time, then read again", async () => {
        db();
        const t0 = 1_000_000;
        await listOptions(admin, t0);
        const calls = mocks.query.mock.calls.length;
        await listOptions(admin, t0 + OPTIONS_TTL_MS - 1);
        expect(mocks.query.mock.calls.length).toBe(calls);
        await listOptions({ ...admin, workspaceId: "ws-2" }, t0 + 1);
        expect(mocks.query.mock.calls.length).toBeGreaterThan(calls);
        const afterOther = mocks.query.mock.calls.length;
        await listOptions(member, t0 + 1);
        expect(mocks.query.mock.calls.length).toBeGreaterThan(afterOther);
        const before = mocks.query.mock.calls.length;
        await listOptions(admin, t0 + OPTIONS_TTL_MS + 1);
        expect(mocks.query.mock.calls.length).toBeGreaterThan(before);
    });

    it("says when there are more lists than it returns", async () => {
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM lead_sheets") ? Array.from({ length: MAX_LIST_OPTIONS + 1 }, (_, i) => ({ id: `s${i}`, name: `S${i}` })) : []));
        const o = await listOptions(admin);
        expect(o.lists).toHaveLength(MAX_LIST_OPTIONS);
        expect(o.truncated).toBe(true);
    });
});

describe("routes", () => {
    async function app() {
        const f: any = Fastify();
        f.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
        await f.register(crmRoutes);
        return f;
    }
    const post = async (url: string, payload: unknown, role = "owner") => (await app()).inject({ method: "POST", url, payload: payload as any, headers: { "x-test-role": role } });

    it("people/list and the saved view body accept the new filters; bad values are 400 with violations", async () => {
        script({ sheets: ["s-1"] });
        for (const url of ["/api/v1/crm/people/list", "/api/v1/crm/people/outreach-summary"]) {
            const ok = await post(url, url.endsWith("list") ? { mode: "outreach", filters: { lead_sheet_ids: ["s-1"], campaign_state: "active" } } : { filters: { lead_sheet_ids: ["s-1"], campaign_state: "no_campaign" } });
            expect(ok.statusCode, ok.body).toBe(200);
        }
        const tooMany = await post("/api/v1/crm/people/list", { filters: { lead_sheet_ids: Array.from({ length: 21 }, (_, i) => `s${i}`) } });
        expect(tooMany.statusCode).toBe(400);
        expect(tooMany.json().violations ?? tooMany.json().error).toBeTruthy();
        for (const filters of [{ campaign_state: "paused" }, { campaign_state: 1 }, { lead_sheet_ids: "s-1" }, { lead_sheet_ids: [""] }]) {
            expect((await post("/api/v1/crm/people/list", { filters })).statusCode, JSON.stringify(filters)).toBe(400);
        }
        const view = await post("/api/v1/crm/views", { object_type: "person", name: "V", filters: { lead_sheet_ids: ["s-1"], campaign_state: "active" } });
        expect(view.statusCode, view.body).not.toBe(400);
        expect((await post("/api/v1/crm/views", { object_type: "person", name: "V", filters: { campaign_state: "sometimes" } })).statusCode).toBe(400);
    });

    it("a foreign or missing list is a 404 on the list, the counters and the export", async () => {
        script({ sheets: [] });
        for (const url of ["/api/v1/crm/people/list", "/api/v1/crm/people/outreach-summary", "/api/v1/crm/people/outreach-export"]) {
            const res = await post(url, { filters: { lead_sheet_ids: ["foreign"] }, ...(url.endsWith("list") ? { mode: "outreach" } : {}) });
            expect(res.statusCode, url).toBe(404);
            expect(res.json().error.message).toBe("Lead sheet not found");
        }
    });

    it("list-options answers { success, data }, a viewer may read it, and it takes no body fields", async () => {
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM lead_sheets") ? [{ id: "s-1", name: "Alpha" }] : []));
        const res = await post("/api/v1/crm/people/list-options", {}, "viewer");
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json().data).toMatchObject({ campaigns: [], lists: [{ id: "s-1", name: "Alpha", lead_count: 0, campaign: null, state: "no_campaign" }], states: { active: { leads: 0 }, not_active: { leads: 0 }, no_campaign: { leads: 0 } }, truncated: false });
        expect((await post("/api/v1/crm/people/list-options", { workspace_id: "other" })).statusCode).toBe(400);
    });
});
