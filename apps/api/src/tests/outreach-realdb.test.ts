/**
 * Real-database checks for the CRM Outreach view and the lead linking job.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied.
 * It seeds 12,000 leads in one workspace and 3,000 in another (duplicates across sheets, leads that cannot be linked,
 * a campaign without a sheet), runs the linking job, then compares the Outreach numbers with the old Lead Tracker's own
 * counting SQL (buildLeadListQuery) used as the oracle. Never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Outreach view on a real database", () => {
    let execute: any, query: any, closePool: any;
    let outreach: any, link: any, peopleSvc: any, llq: any;

    const WS1 = "ws-out-1", WS2 = "ws-out-2";
    const admin = { workspaceId: WS1, userId: "u-out-admin", role: "admin" };
    const member = { workspaceId: WS1, userId: "u-out-member", role: "member" };
    const admin2 = { workspaceId: WS2, userId: "u-out-admin2", role: "admin" };
    const N1 = 12_000, N2 = 3_000, HUMANS1 = 8_000;
    const STATUSES = ["pending", "initialized", "profile_viewed", "connection_sent", "accepted", "messaged", "replied", "declined", "failed", "connection_sent", "pending", "completed"];

    const leadId = (ws: number, i: number) => `00000000-0000-4${ws}00-8000-${String(i).padStart(12, "0")}`;
    const cols = ["id", "workspace_id", "lead_sheet_id", "campaign_id", "profile_id", "name", "email", "status", "created_at", "updated_at", "sent_date", "response_date", "sent_follow_up_indexes", "has_connection_note"];

    async function seed(ws: string, wsNo: number, n: number, humans: number) {
        for (let from = 0; from < n; from += 1000) {
            const rows: any[] = [];
            for (let i = from; i < Math.min(n, from + 1000); i++) {
                const unlinkable = i % 40 === 7;
                const h = i % humans;
                const bucket = i % 3;
                const at = new Date(Date.UTC(2026, 8, 1) + i * 60_000);
                const status = STATUSES[(Math.imul(i, 2654435761) >>> 0) % STATUSES.length]!; // spread over sheets and humans
                rows.push([
                    leadId(wsNo, i), ws, bucket === 0 ? `sheet-a${wsNo}` : bucket === 1 ? `sheet-b${wsNo}` : `sheet-z${wsNo}`, bucket === 2 ? `camp-c${wsNo}` : null,
                    unlinkable ? "" : `ACoAAA${String(h).padStart(12, "0")}Xy`, unlinkable ? `Anon ${i}` : `Person ${h}${i % 500 === 3 ? " zzq" : ""}`, null,
                    status, at, at, status === "pending" ? null : at, status === "replied" ? at : null, status === "messaged" ? "[0,1]" : null, i % 5 === 0 ? 1 : 0,
                ]);
            }
            await execute(`INSERT INTO leads (${cols.join(",")}) VALUES ${rows.map(() => `(${cols.map(() => "?").join(",")})`).join(",")}`, rows.flat());
        }
    }

    const all = async (ctx: any, filters: any = {}, sort?: any) => {
        const items: any[] = [];
        let cursor: string | null = null;
        let total: number | null = null;
        do {
            const r: any = await outreach.listOutreach(ctx, { filters, sort, limit: 200, cursor });
            if (total === null) total = r.total;
            items.push(...r.items);
            cursor = r.next_cursor;
        } while (cursor);
        return { items, total };
    };
    const oracle = async (ws: string, scope: { campaign_id?: string; lead_sheet_id?: string } = {}, q?: string) => {
        const built = llq.buildLeadListQuery({ ...scope, q }, ws);
        const rows = await query(built.statusCountsSql, built.statusCountsParams);
        const counts: Record<string, number> = {};
        for (const r of rows) counts[r.status ?? "pending"] = Number(r.n);
        const total = Number((await query(built.countSql, built.countParams))[0].count);
        return { counts, total };
    };
    const time = async (fn: () => Promise<unknown>, runs = 5) => {
        const t: number[] = [];
        for (let i = 0; i < runs; i++) {
            const s = performance.now();
            await fn();
            t.push(performance.now() - s);
        }
        t.sort((a, b) => a - b);
        return { median: Math.round(t[Math.floor(t.length / 2)]!), max: Math.round(t[t.length - 1]!) };
    };

    const WORKSPACES = [WS1, WS2, "ws-out-conc"];
    async function cleanup() {
        const mark = WORKSPACES.map(() => "?").join(",");
        for (const t of ["search_index", "leads", "person_identifiers", "company_identifiers", "people", "companies", "campaigns", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, WORKSPACES);
        }
        await execute(`DELETE FROM workspaces WHERE id IN (${mark})`, WORKSPACES);
        await execute(`DELETE FROM search_watermark WHERE name LIKE 'crm_link_%'`);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        outreach = await import("../services/crm/outreach.service.js");
        link = await import("../services/crm/link-leads.service.js");
        peopleSvc = await import("../services/crm/people.service.js");
        llq = await import("../lib/lead-list-query.js");
        if (process.env.OUTREACH_REUSE_SEED) return; // development: reuse the seed and its linking from an OUTREACH_KEEP_DATA run
        await cleanup();
        for (const [id, owner] of [[WS1, "u-out-admin"], [WS2, "u-out-admin2"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS1, "u-out-admin", "admin"], [WS1, "u-out-member", "member"], [WS2, "u-out-admin2", "admin"]]) await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        for (const [no, ws] of [[1, WS1], [2, WS2]] as const) {
            await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id, created_at) VALUES (?, ?, ?, ?, NOW(3)), (?, ?, ?, ?, NOW(3)), (?, ?, ?, NULL, NOW(3))`, [
                `camp-a${no}`, "Campaign A", ws, `sheet-a${no}`, `camp-b${no}`, "Campaign B", ws, `sheet-b${no}`, `camp-c${no}`, "Campaign C", ws,
            ]);
        }
        await seed(WS1, 1, N1, HUMANS1);
        await seed(WS2, 2, N2, 2_000);
    }, 120_000);

    afterAll(async () => {
        if (!process.env.OUTREACH_KEEP_DATA) await cleanup(); // OUTREACH_KEEP_DATA=1 leaves the seed for EXPLAIN and profiling
        await closePool?.();
    });

    it("the linking job links everything it can, in batches, and is idempotent", async () => {
        const started = performance.now();
        let passes = 0;
        let linked = 0;
        let last: any;
        for (; passes < 400; passes++) {
            last = await link.runIncrementalLeadLinking(null, { budgetMs: 600_000 });
            linked += last.linked;
            const left = Number((await query(`SELECT COUNT(*) n FROM leads WHERE person_id IS NULL AND profile_id <> ''`))[0].n);
            if (left === 0) break;
        }
        console.log(`   linking: ${passes + 1} passes, ${linked} leads linked in ${Math.round(performance.now() - started)} ms`);
        const unlinked = Number((await query(`SELECT COUNT(*) n FROM leads WHERE workspace_id = ? AND person_id IS NULL`, [WS1]))[0].n);
        const unlinkable = Number((await query(`SELECT COUNT(*) n FROM leads WHERE workspace_id = ? AND profile_id = ''`, [WS1]))[0].n);
        assert.equal(unlinked, unlinkable, "only the leads with nothing to identify them by stay unlinked");
        const people = Number((await query(`SELECT COUNT(*) n FROM people WHERE workspace_id = ?`, [WS1]))[0].n);
        const distinct = Number((await query(`SELECT COUNT(DISTINCT person_id) n FROM leads WHERE workspace_id = ? AND person_id IS NOT NULL`, [WS1]))[0].n);
        assert.equal(people, distinct, "one person per human, no orphan people");
        assert.ok(people < N1 - unlinkable, "duplicates across sheets collapsed");
        // idempotent: another pass changes nothing
        const before = Number((await query(`SELECT COUNT(*) n FROM people`))[0].n);
        const again = await link.runIncrementalLeadLinking(null);
        assert.equal(again.people_created, 0);
        assert.equal(again.linked, 0);
        assert.equal(Number((await query(`SELECT COUNT(*) n FROM people`))[0].n), before);
        // the cursors moved to the target
        const cur = await query(`SELECT name, last_ts FROM search_watermark WHERE name LIKE 'crm_link_%'`);
        assert.equal(cur.length, 3);
    }, 900_000);

    it("one person with leads in several sheets is ONE row, the unlinkable leads are rows of their own", async () => {
        const { items, total } = await all(admin);
        const leadsInRows = items.reduce((n, i) => n + i.outreach.lead_count, 0);
        assert.equal(leadsInRows, N1, "every lead is in exactly one row");
        assert.equal(items.length, total);
        assert.equal(new Set(items.map((i) => i.id)).size, items.length, "no row twice across pages");
        const virtual = items.filter((i) => i.unlinked);
        assert.equal(virtual.length, Math.ceil((N1 - 7) / 40), "one row per unlinkable lead");
        assert.ok(virtual.every((v) => v.lead_id && v.lead_sheet_id && v.full_name.startsWith("Anon")));
        const dup = items.find((i) => !i.unlinked && i.outreach.lead_count === 2)!;
        assert.ok(dup, "a person with two leads");
        assert.equal(dup.outreach.leads.length, 2);
        assert.equal(dup.lead_count, 2);
        const peopleN = Number((await query(`SELECT COUNT(*) n FROM people WHERE workspace_id = ?`, [WS1]))[0].n);
        assert.equal(items.filter((i) => !i.unlinked).length, peopleN, "every person with leads, once");
    }, 120_000);

    it("counters and chips equal the old tracker's counts (workspace, every campaign scope, search)", async () => {
        const sum = await outreach.outreachSummary(admin, {});
        const o = await oracle(WS1);
        assert.deepEqual(sum.lead_status_counts, o.counts);
        assert.equal(sum.totals.leads, o.total);
        assert.equal(sum.totals.leads, N1);
        assert.equal(sum.totals.unlinked_leads, Math.ceil((N1 - 7) / 40));
        for (const [campaign, scope] of [["camp-a1", { lead_sheet_id: "sheet-a1" }], ["camp-b1", { lead_sheet_id: "sheet-b1" }], ["camp-c1", { campaign_id: "camp-c1" }]] as const) {
            const s = await outreach.outreachSummary(admin, { filters: { campaign_id: campaign } });
            const oc = await oracle(WS1, scope);
            assert.deepEqual(s.lead_status_counts, oc.counts, `campaign ${campaign}`);
            assert.equal(s.totals.leads, oc.total);
            const list = await all(admin, { campaign_id: campaign });
            assert.equal(list.items.reduce((n, i) => n + i.outreach.lead_count, 0), oc.total, "the list holds exactly those leads");
        }
        const q = await outreach.outreachSummary(admin, { filters: { q: "zzq" } });
        const oq = await oracle(WS1, {}, "zzq");
        assert.deepEqual(q.lead_status_counts, oq.counts);
        // people counts: never more than lead counts, and at least one when there are leads
        for (const [s, n] of Object.entries(sum.lead_status_counts)) assert.ok(sum.person_status_counts[s] <= (n as number) && sum.person_status_counts[s] >= 1);
        assert.ok(sum.totals.people < sum.totals.leads, "duplicates collapse");
        const s2 = await outreach.outreachSummary(admin2, {});
        assert.deepEqual(s2.lead_status_counts, (await oracle(WS2)).counts);
    }, 120_000);

    it("a status filter matches people with ANY lead in that status; the headline follows the rule", async () => {
        const { items, total } = await all(admin, { outreach_status: ["replied"] });
        const o = await oracle(WS1);
        assert.ok(total! > 0 && total! <= o.counts.replied!);
        assert.ok(items.every((i) => i.outreach.leads.some((l: any) => l.status === "replied")));
        assert.ok(items.every((i) => i.outreach.status === "replied"), "replied always wins the headline");
        const waiting = await all(admin, { outreach_status: ["connection_sent"] });
        assert.ok(waiting.items.every((i) => i.outreach.leads.some((l: any) => l.status === "connection_sent")));
        // a person furthest along at "messaged" with a failed lead elsewhere shows messaged, not failed
        const mixed = (await all(admin)).items.filter((i) => i.outreach.leads.length === 2 && new Set(i.outreach.leads.map((l: any) => l.status)).size === 2);
        assert.ok(mixed.length > 0);
        const rank = (s: string) => ({ replied: 200, completed: 100, messaged: 40, accepted: 30, connection_sent: 20, profile_viewed: 0, initialized: 10, pending: 5, declined: -10, failed: -20 } as any)[s] ?? 0;
        for (const m of mixed) {
            const best = Math.max(...m.outreach.leads.map((l: any) => rank(l.status)));
            assert.equal(rank(m.outreach.status), best, `headline ${m.outreach.status} of ${m.outreach.leads.map((l: any) => l.status)}`);
        }
        // the outreach_status filter also works on the plain people list
        const plain = await peopleSvc.listPeople(admin, { filters: { outreach_status: ["replied"] }, include_outreach: true, limit: 50 });
        assert.ok(plain.items.length > 0 && plain.items.every((i: any) => i.outreach.leads.some((l: any) => l.status === "replied")));
    }, 120_000);

    it("sorts, pages without repeats, and members never see hidden people", async () => {
        for (const field of ["recent", "progression", "score", "name"]) {
            const a = await outreach.listOutreach(admin, { sort: { field }, limit: 50 });
            const b = await outreach.listOutreach(admin, { sort: { field }, limit: 50, cursor: a.next_cursor });
            assert.equal(a.items.length, 50);
            assert.equal(new Set([...a.items, ...b.items].map((i: any) => i.id)).size, 100, `${field}: no repeats across pages`);
        }
        const byName = (await outreach.listOutreach(admin, { sort: { field: "name" }, limit: 100 })).items.map((i: any) => i.full_name.toLowerCase());
        assert.deepEqual(byName, [...byName].sort());
        const recent = (await outreach.listOutreach(admin, { sort: { field: "recent" }, limit: 100 })).items.map((i: any) => i.outreach.leads.map((l: any) => l.updated_at).sort().pop());
        assert.deepEqual(recent, [...recent].sort().reverse());
        const some = (await outreach.listOutreach(admin, { limit: 20, filters: { outreach_status: ["accepted"] } })).items.find((i: any) => !i.unlinked)!;
        await execute(`UPDATE people SET hidden = 1 WHERE id = ? AND workspace_id = ?`, [some.id, WS1]);
        const totalAdmin = (await outreach.outreachSummary(admin, {})).totals;
        const totalMember = (await outreach.outreachSummary(member, {})).totals;
        assert.equal(totalAdmin.leads, N1);
        assert.equal(totalMember.leads, N1 - some.lead_count);
        assert.ok(!(await all(member)).items.some((i) => i.id === some.id));
        await execute(`UPDATE people SET hidden = 0 WHERE id = ? AND workspace_id = ?`, [some.id, WS1]);
    }, 120_000);

    it("workspace isolation: rows, counts and the campaign filter never cross workspaces", async () => {
        const ws2 = await all(admin2);
        assert.equal(ws2.items.reduce((n, i) => n + i.outreach.lead_count, 0), N2);
        for (const i of ws2.items) for (const l of i.outreach.leads) assert.equal(l.workspace_id, WS2);
        await assert.rejects(outreach.listOutreach(admin2, { filters: { campaign_id: "camp-a1" } }), /not found/);
        await assert.rejects(outreach.outreachSummary(admin2, { filters: { campaign_id: "camp-a1" } }), /not found/);
        await assert.rejects(outreach.exportOutreach(admin2, { filters: { campaign_id: "camp-a1" } }), /not found/);
        const people1 = new Set((await all(admin)).items.map((i) => i.id));
        assert.ok(!ws2.items.some((i) => people1.has(i.id)));
    }, 120_000);

    it("CSV export holds exactly the filtered leads, one row each, formulas neutralised", async () => {
        await execute(`UPDATE leads SET name = '=HYPERLINK("x")' WHERE id = ? AND workspace_id = ?`, [leadId(1, 1), WS1]);
        const read = async (filters: any) => {
            const out = await outreach.exportOutreach(admin, { filters });
            let text = "";
            for await (const chunk of out.stream) text += chunk;
            return { text, ...out };
        };
        const full = await read({});
        const lines = full.text.trim().split("\r\n");
        assert.equal(lines.length - 1, Math.min(N1, outreach.EXPORT_MAX), "header plus one line per lead (no embedded newlines in the seed)");
        assert.ok(lines[0]!.includes("Messages sent"));
        assert.ok(full.text.includes(`'=HYPERLINK`), "a leading = is neutralised");
        const camp = await read({ campaign_id: "camp-c1", outreach_status: ["replied"] });
        assert.ok(camp.text.trim().split("\r\n").length > 1, "there are replied leads in campaign C");
        const o = await outreach.outreachSummary(admin, { filters: { campaign_id: "camp-c1" } });
        assert.equal(camp.text.trim().split("\r\n").length - 1, o.lead_status_counts.replied ?? 0);
        assert.ok(camp.text.includes("Campaign C"));
        assert.ok(camp.text.includes(",Replied,"));
    }, 120_000);

    it("timings on 12,000 leads", async () => {
        const list = await time(() => outreach.listOutreach(admin, { limit: 50 }));
        const listPage2 = await time(async () => outreach.listOutreach(admin, { limit: 50, cursor: Buffer.from(JSON.stringify({ o: 2000 })).toString("base64url") }));
        const listProg = await time(() => outreach.listOutreach(admin, { limit: 50, sort: { field: "progression" } }));
        const listScore = await time(() => outreach.listOutreach(admin, { limit: 50, sort: { field: "score" } }));
        const listName = await time(() => outreach.listOutreach(admin, { limit: 50, sort: { field: "name" } }));
        const listFiltered = await time(() => outreach.listOutreach(admin, { limit: 50, filters: { outreach_status: ["replied"], campaign_id: "camp-a1", q: "Person" } }));
        const summary = await time(() => outreach.outreachSummary(admin, {}));
        const summaryCampaign = await time(() => outreach.outreachSummary(admin, { filters: { campaign_id: "camp-a1", q: "Person" } }));
        const plain = await time(() => peopleSvc.listPeople(admin, { limit: 50, include_outreach: true }));
        const t = { list, listPage2, listProg, listScore, listName, listFiltered, summary, summaryCampaign, plainWithOutreach: plain };
        console.log("   timings (ms, 12,000 leads):", JSON.stringify(t));
        for (const [k, v] of Object.entries(t)) assert.ok((v as any).median < 600, `${k} median ${(v as any).median} ms`);
    }, 120_000);

    it("concurrent linking passes never create a person twice", async () => {
        const ws = "ws-out-conc";
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [ws, ws, "u-out-admin"]);
        const rows: any[] = [];
        for (let i = 0; i < 400; i++) {
            const h = i % 100;
            const at = new Date("2026-09-01T00:00:00Z");
            rows.push([`00000000-0000-4900-8000-${String(i).padStart(12, "0")}`, ws, `sheet-${i % 4}`, null, `ACoAAC${String(h).padStart(12, "0")}Zz`, `Conc ${h}`, null, "pending", at, at, null, null, null, 0]);
        }
        await execute(`INSERT INTO leads (${cols.join(",")}) VALUES ${rows.map(() => `(${cols.map(() => "?").join(",")})`).join(",")}`, rows.flat());
        await Promise.all([1, 2, 3, 4].map(() => link.runIncrementalLeadLinking(null, { budgetMs: 300_000 })));
        for (let i = 0; i < 6; i++) await link.runIncrementalLeadLinking(null);
        const people = Number((await query(`SELECT COUNT(*) n FROM people WHERE workspace_id = ?`, [ws]))[0].n);
        const linked = Number((await query(`SELECT COUNT(*) n FROM leads WHERE workspace_id = ? AND person_id IS NOT NULL`, [ws]))[0].n);
        const ids = Number((await query(`SELECT COUNT(*) n FROM person_identifiers WHERE workspace_id = ?`, [ws]))[0].n);
        assert.equal(people, 100, "four concurrent workers, one person per human");
        assert.equal(ids, 100);
        assert.equal(linked, 400);
    }, 300_000);
});
