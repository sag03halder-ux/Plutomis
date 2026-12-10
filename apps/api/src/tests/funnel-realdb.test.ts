/**
 * Real-database checks for the funnel (F1) and its Outreach drill-down.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied
 * (through 48). Seeds 12,000 leads in one workspace and 3,000 in another (people with several leads, leads without a
 * person, hidden people, ignored leads, leads known only by their status, legacy leads without sent_date, a campaign
 * without a sheet), then compares:
 *   - every funnel number with an independent plain-JS oracle that implements the definitions straight from the rows,
 *   - every funnel number with the Outreach side: totals.leads of outreachSummary and the people total of listOutreach
 *     for the same stage, state and cohort (the drill-down equality),
 *   - tenancy (foreign campaign and sheet ids are the shared 404; nothing crosses workspaces).
 * and prints the timings of the funnel and of the drill-down. Never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

type Row = Record<string, any>;
const STAGES = ["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"] as const;
const STATES = ["reached", "moved_on", "waiting", "ended"] as const;

describe.skipIf(!URL_)("Funnel on a real database", () => {
    let execute: any, query: any, closePool: any;
    let funnel: any, outreach: any, period: any;

    const WS1 = "ws-fun-1", WS2 = "ws-fun-2";
    const admin = { workspaceId: WS1, userId: "u-fun-admin", role: "admin" };
    const member = { workspaceId: WS1, userId: "u-fun-member", role: "member" };
    const admin2 = { workspaceId: WS2, userId: "u-fun-admin2", role: "admin" };
    const N1 = 12_000, N2 = 3_000, HUMANS1 = 8_000;
    const WORKSPACES = [WS1, WS2];

    const leadId = (ws: number, i: number) => `00000000-0000-4${ws}00-9000-${String(i).padStart(12, "0")}`;
    const personId = (ws: number, h: number) => `00000000-0000-4${ws}00-a000-${String(h).padStart(12, "0")}`;
    // a well mixed hash, so statuses, dates and people are not correlated with each other
    const hash = (i: number, salt = 0) => {
        let x = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
        return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
    };
    const DAY = 86_400_000;
    const T0 = Date.UTC(2026, 8, 20); // 20 Sep 2026

    const cols = [
        "id", "workspace_id", "lead_sheet_id", "campaign_id", "person_id", "profile_id", "name", "status", "ignored_previous_status",
        "created_at", "updated_at", "profile_viewed_date", "sent_date", "accepted_date", "first_message_date", "inmail_sent_date",
        "sent_follow_up_indexes", "email_follow_up_indexes", "last_follow_up_date", "response_date", "first_response_date", "reply_count", "email_reply_count",
    ];

    /** One lead of the seed. The path decides which facts the row has (a lead can be known only by its status). */
    function makeLead(wsNo: number, ws: string, i: number, humans: number): Row {
        const bucket = i % 3;
        const h = i % humans;
        const created = T0 + i * 60_000 * 3;
        const day = (offset: number, jitter = 0) => new Date(T0 + (offset + hash(i, 3) * 20) * DAY + jitter);
        const r = hash(i, 1);
        const row: Row = {
            id: leadId(wsNo, i), workspace_id: ws,
            lead_sheet_id: bucket === 0 ? `fsheet-a${wsNo}` : bucket === 1 ? `fsheet-b${wsNo}` : `fsheet-z${wsNo}`,
            campaign_id: bucket === 2 ? `fcamp-c${wsNo}` : null,
            person_id: i % 40 === 7 ? null : personId(wsNo, h),
            profile_id: `p-${wsNo}-${h}`, name: `Lead ${i}`, status: "pending", ignored_previous_status: null,
            created_at: new Date(created), updated_at: new Date(created), profile_viewed_date: null, sent_date: null, accepted_date: null,
            first_message_date: null, inmail_sent_date: null, sent_follow_up_indexes: null, email_follow_up_indexes: null,
            last_follow_up_date: null, response_date: null, first_response_date: null, reply_count: 0, email_reply_count: 0,
        };
        const viewed = () => { row.profile_viewed_date = day(0); };
        const sent = () => { row.sent_date = day(2); };
        const accepted = () => { row.accepted_date = day(5); };
        if (r < 0.14) { row.status = i % 2 ? "pending" : "initialized"; }
        else if (r < 0.22) { row.status = "profile_viewed"; viewed(); }
        else if (r < 0.40) { row.status = "connection_sent"; viewed(); sent(); }
        else if (r < 0.44) { row.status = "connection_sent"; } // legacy: sent before PR 23, no dates at all
        else if (r < 0.52) { row.status = "accepted"; viewed(); sent(); accepted(); }
        else if (r < 0.56) { row.status = "accepted"; } // status only, no dates
        else if (r < 0.64) { row.status = "messaged"; viewed(); sent(); accepted(); row.first_message_date = day(7); row.sent_follow_up_indexes = "[0]"; row.last_follow_up_date = row.first_message_date; }
        else if (r < 0.68) { row.status = "messaged"; row.sent_follow_up_indexes = "[0,1]"; row.last_follow_up_date = day(9); } // no first_message_date
        else if (r < 0.73) { row.status = "replied"; viewed(); sent(); accepted(); row.first_message_date = day(7); row.sent_follow_up_indexes = "[0]"; row.response_date = day(9); row.first_response_date = day(8); row.reply_count = 1 + (i % 3); }
        else if (r < 0.77) { row.status = "replied"; row.response_date = day(9); } // legacy reply: response_date only, nothing else
        else if (r < 0.80) { row.status = "completed"; viewed(); sent(); accepted(); row.sent_follow_up_indexes = "[0,1,2]"; row.last_follow_up_date = day(12); }
        else if (r < 0.83) { row.status = "failed"; viewed(); }
        else if (r < 0.85) { row.status = "declined"; viewed(); sent(); }
        else if (r < 0.87) { row.status = "withdrawn"; viewed(); sent(); }
        else if (r < 0.92) {
            row.status = "ignored";
            row.ignored_previous_status = ["pending", "connection_sent", "accepted", "messaged", "replied"][i % 5]!;
            if (i % 5 >= 1) { viewed(); sent(); }
            if (i % 5 >= 2) accepted();
        }
        else if (r < 0.95) { row.status = "accepted"; viewed(); sent(); accepted(); row.reply_count = 1; row.response_date = day(6); } // replied to the note: reply with status accepted
        else if (r < 0.97) { row.status = "initialized"; row.inmail_sent_date = day(3); }
        else { row.status = "messaged"; viewed(); sent(); accepted(); row.email_follow_up_indexes = "[0]"; row.last_follow_up_date = day(8); row.email_reply_count = i % 2; }
        return row;
    }

    async function seed(ws: string, wsNo: number, n: number, humans: number) {
        for (let h = 0; h < humans; h += 1000) {
            const people: any[] = [];
            for (let k = h; k < Math.min(humans, h + 1000); k++) people.push([personId(wsNo, k), ws, `Person ${k}`, k % 97 === 0 ? 1 : 0]);
            await execute(`INSERT INTO people (id, workspace_id, full_name, hidden) VALUES ${people.map(() => "(?,?,?,?)").join(",")}`, people.flat());
        }
        for (let from = 0; from < n; from += 1000) {
            const rows: any[] = [];
            for (let i = from; i < Math.min(n, from + 1000); i++) rows.push(cols.map((c) => makeLead(wsNo, ws, i, humans)[c]));
            await execute(`INSERT INTO leads (${cols.join(",")}) VALUES ${rows.map(() => `(${cols.map(() => "?").join(",")})`).join(",")}`, rows.flat());
        }
    }

    // ------------------------------------------------------------------------------------------------ the oracle
    // Written from the definitions, not from the SQL builders.
    const STATUS_REACHES: Record<string, number> = { profile_viewed: 1, connection_sent: 2, accepted: 3, sending_message: 3, messaged: 4, replied: 5 };
    const DEAD = new Set(["declined", "failed", "bounced", "withdrawn", "cancelled", "unavailable", "archived", "completed", "ignored"]);
    const hasIdx = (s: unknown) => typeof s === "string" && /[0-9]/.test(s);
    const eff = (r: Row) => (r.status === "ignored" ? r.ignored_previous_status ?? "pending" : r.status ?? "pending");
    function direct(r: Row): boolean[] {
        const s = eff(r);
        const by = (k: number) => STATUS_REACHES[s] === k;
        return [
            true,
            !!r.profile_viewed_date || by(1),
            !!r.sent_date || by(2),
            !!r.accepted_date || by(3),
            !!r.first_message_date || !!r.inmail_sent_date || hasIdx(r.sent_follow_up_indexes) || hasIdx(r.email_follow_up_indexes) || by(4),
            !!r.first_response_date || !!r.response_date || Number(r.reply_count) > 0 || Number(r.email_reply_count) > 0 || by(5),
        ];
    }
    const reached = (r: Row, k: number) => direct(r).slice(k).some(Boolean);
    const recorded = (r: Row, k: number) => [!!r.created_at, !!r.profile_viewed_date, !!r.sent_date, !!r.accepted_date, !!r.first_message_date || !!r.inmail_sent_date, !!r.first_response_date][k]!;
    const dead = (r: Row) => DEAD.has(r.status ?? "pending");
    const inState = (r: Row, k: number, state: string) => {
        if (!reached(r, k)) return false;
        if (state === "reached") return true;
        const moved = k < 5 && reached(r, k + 1);
        if (state === "moved_on") return moved;
        return !moved && (state === "ended" ? dead(r) : !dead(r));
    };
    const contacted = (r: Row) => {
        const a = r.sent_date as Date | null, b = r.inmail_sent_date as Date | null;
        return a && b ? new Date(Math.min(+a, +b)) : a ?? b;
    };
    const anchorOf = (r: Row, anchor: string) => (anchor === "added_in_period" ? r.created_at ?? null : contacted(r));

    let rows1: Row[] = [], rows2: Row[] = [], hiddenPersons1 = new Set<string>();
    const loadRows = async (ws: string) => (await query(`SELECT l.*, p.hidden AS person_hidden FROM leads l LEFT JOIN people p ON p.id = l.person_id AND p.workspace_id = l.workspace_id WHERE l.workspace_id = ?`, [ws])) as Row[];

    type Sel = { campaign?: string; sheet?: string; per?: { from: string; to: string; tz: string; anchor?: string } };
    const inScope = (r: Row, sel: Sel, campaigns: Record<string, string | null>) => {
        if (sel.campaign) {
            const sheet = campaigns[sel.campaign];
            if (sheet ? r.lead_sheet_id !== sheet : r.campaign_id !== sel.campaign) return false;
        }
        if (sel.sheet && r.lead_sheet_id !== sel.sheet) return false;
        if (sel.per) {
            const b = period.periodBounds(sel.per.from, sel.per.to, sel.per.tz);
            const a = anchorOf(r, sel.per.anchor ?? "contacted_in_period");
            if (!a || a < b.from || a >= b.to) return false;
        }
        return true;
    };
    const CAMPAIGN_SHEETS: Record<string, string | null> = { "fcamp-a1": "fsheet-a1", "fcamp-b1": "fsheet-b1", "fcamp-c1": null };
    const selectedRows = (ctx: any, sel: Sel) =>
        (ctx.workspaceId === WS1 ? rows1 : rows2).filter((r) => inScope(r, sel, CAMPAIGN_SHEETS) && (ctx.role !== "member" || !r.person_hidden));
    const peopleCount = (rs: Row[]) => new Set(rs.map((r) => r.person_id ?? `lead:${r.id}`)).size;

    const toInput = (sel: Sel) => ({
        scope: { ...(sel.campaign ? { campaign_id: sel.campaign } : {}), ...(sel.sheet ? { lead_sheet_id: sel.sheet } : {}) },
        ...(sel.per ? { from: sel.per.from, to: sel.per.to, tz: sel.per.tz, anchor: sel.per.anchor ?? "contacted_in_period" } : {}),
    });
    const toFilters = (sel: Sel, stage?: string, state?: string) => ({
        ...(sel.campaign ? { campaign_id: sel.campaign } : {}),
        ...(sel.sheet ? { lead_sheet_ids: [sel.sheet] } : {}),
        ...(sel.per || stage
            ? { funnel: { ...(stage ? { stage, state } : {}), ...(sel.per ? { from: sel.per.from, to: sel.per.to, tz: sel.per.tz, anchor: sel.per.anchor ?? "contacted_in_period" } : {}) } }
            : {}),
    });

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

    async function cleanup() {
        const mark = WORKSPACES.map(() => "?").join(",");
        for (const t of ["search_index", "leads", "person_identifiers", "company_identifiers", "people", "companies", "campaigns", "lead_sheets", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, WORKSPACES);
        }
        await execute(`DELETE FROM workspaces WHERE id IN (${mark})`, WORKSPACES);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        funnel = await import("../services/funnel/funnel.service.js");
        outreach = await import("../services/crm/outreach.service.js");
        period = await import("../services/funnel/period.js");
        if (!process.env.FUNNEL_REUSE_SEED) {
            await cleanup();
            for (const [id, owner] of [[WS1, "u-fun-admin"], [WS2, "u-fun-admin2"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
            for (const [ws, u, role] of [[WS1, "u-fun-admin", "admin"], [WS1, "u-fun-member", "member"], [WS2, "u-fun-admin2", "admin"]]) await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
            for (const [no, ws] of [[1, WS1], [2, WS2]] as const) {
                for (const s of [`fsheet-a${no}`, `fsheet-b${no}`, `fsheet-z${no}`]) await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, ?)`, [s, ws, s]);
                await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id, created_at) VALUES (?, ?, ?, ?, NOW(3)), (?, ?, ?, ?, NOW(3)), (?, ?, ?, NULL, NOW(3))`, [
                    `fcamp-a${no}`, "Campaign A", ws, `fsheet-a${no}`, `fcamp-b${no}`, "Campaign B", ws, `fsheet-b${no}`, `fcamp-c${no}`, "Campaign C", ws,
                ]);
            }
            await seed(WS1, 1, N1, HUMANS1);
            await seed(WS2, 2, N2, 2_000);
        }
        rows1 = await loadRows(WS1);
        rows2 = await loadRows(WS2);
        hiddenPersons1 = new Set(rows1.filter((r) => r.person_hidden).map((r) => r.person_id));
    }, 180_000);

    afterAll(async () => {
        if (!process.env.FUNNEL_KEEP_DATA) await cleanup();
        await closePool?.();
    });

    const BERLIN = { from: "2026-10-01", to: "2026-10-31", tz: "Europe/Berlin" };
    const LA = { from: "2026-10-05", to: "2026-11-02", tz: "America/Los_Angeles", anchor: "added_in_period" };
    const KOLKATA = { from: "2026-09-25", to: "2026-10-10", tz: "Asia/Kolkata" };

    function assertStagesEqualOracle(res: any, rs: Row[], label: string) {
        assert.equal(res.meta.total_leads, rs.length, `${label}: total leads`);
        STAGES.forEach((key, k) => {
            const s = res.stages[k];
            assert.equal(s.key, key);
            assert.equal(s.tracked, true);
            const reachedRows = rs.filter((r) => reached(r, k));
            const want = {
                reached: reachedRows.length,
                people: peopleCount(reachedRows),
                implied: reachedRows.filter((r) => !direct(r)[k]).length,
                inferred: reachedRows.filter((r) => !recorded(r, k)).length,
                waiting: rs.filter((r) => inState(r, k, "waiting")).length,
                ended: rs.filter((r) => inState(r, k, "ended")).length,
                moved_on: k < 5 ? rs.filter((r) => inState(r, k, "moved_on")).length : null,
            };
            assert.deepEqual({ reached: s.reached, people: s.people, implied: s.implied, inferred: s.inferred, waiting: s.waiting, ended: s.ended, moved_on: s.moved_on }, want, `${label}: stage ${key}`);
            assert.equal(s.quality, want.inferred > 0 ? "inferred" : "exact");
            // the three groups cover the reached leads exactly once
            assert.equal((s.moved_on ?? 0) + s.waiting + s.ended, s.reached, `${label}: ${key} split adds up`);
            // conversion denominators: ignored leads that never reached the stage are left out
            if (k > 0) {
                const ignoredStopped = rs.filter((r) => r.status === "ignored" && reached(r, k - 1) && !reached(r, k)).length;
                assert.equal(s.step.denominator, rs.filter((r) => reached(r, k - 1)).length - ignoredStopped, `${label}: ${key} step denominator`);
                assert.equal(s.step.numerator, reachedRows.length);
                const ignoredBefore = rs.filter((r) => r.status === "ignored" && !reached(r, k)).length;
                assert.equal(s.overall.denominator, rs.length - ignoredBefore, `${label}: ${key} overall denominator`);
            }
        });
        for (const u of res.stages.slice(6)) assert.deepEqual(Object.keys(u).sort(), ["key", "label", "reason", "tracked"], "not tracked stages carry no numbers");
        assert.deepEqual(res.stages.slice(6).map((s: any) => s.key), ["qualified", "meeting_booked", "meeting_held", "deal_won"]);
        assert.equal(res.meta.excluded.ignored, rs.filter((r) => r.status === "ignored").length);
    }

    const SELECTIONS: Array<[string, Sel]> = [
        ["workspace, all time", {}],
        ["workspace, Berlin October contacted", { per: BERLIN }],
        ["campaign A (sheet based), LA added", { campaign: "fcamp-a1", per: LA }],
        ["campaign C (no sheet), Kolkata", { campaign: "fcamp-c1", per: KOLKATA }],
        ["campaign B all time", { campaign: "fcamp-b1" }],
        ["sheet z all time", { sheet: "fsheet-z1" }],
    ];

    for (const ctxName of ["admin", "member"] as const) {
        for (const [name, sel] of SELECTIONS) {
            it(`${ctxName}: funnel numbers equal the oracle (${name})`, async () => {
                const ctx = ctxName === "admin" ? admin : member;
                const res = await funnel.runFunnel(ctx, toInput(sel));
                assertStagesEqualOracle(res, selectedRows(ctx, sel), `${ctxName} ${name}`);
            });
        }
    }

    it("members never count hidden people, admins do", async () => {
        assert.ok(hiddenPersons1.size > 0);
        const a = await funnel.runFunnel(admin, {});
        const m = await funnel.runFunnel(member, {});
        assert.equal(a.meta.total_leads, N1);
        assert.ok(m.meta.total_leads < a.meta.total_leads);
        assert.equal(m.meta.total_leads, rows1.filter((r) => !r.person_hidden).length);
    });

    it("the seed really exercises the hard cases", () => {
        const has = (f: (r: Row) => boolean) => rows1.some(f);
        assert.ok(has((r) => r.status === "ignored" && r.ignored_previous_status === "accepted"));
        assert.ok(has((r) => r.status === "connection_sent" && !r.sent_date), "legacy leads without sent_date");
        assert.ok(has((r) => r.status === "replied" && !r.first_response_date), "replies without first_response_date");
        assert.ok(has((r) => r.status === "accepted" && !r.accepted_date), "status-only leads");
        assert.ok(has((r) => r.person_id === null) && has((r) => r.person_hidden));
        const perPerson = new Map<string, number>();
        for (const r of rows1) if (r.person_id) perPerson.set(r.person_id, (perPerson.get(r.person_id) ?? 0) + 1);
        assert.ok([...perPerson.values()].some((c) => c > 1), "people with several leads");
    });

    it("drill-down equality: the Outreach list and counters give the same numbers as the funnel, for every stage and state", async () => {
        const matrix: Array<[any, Sel]> = [
            [admin, {}],
            [member, { campaign: "fcamp-a1", per: BERLIN }],
            [admin, { sheet: "fsheet-b1", per: LA }],
        ];
        for (const [ctx, sel] of matrix) {
            const res = await funnel.runFunnel(ctx, toInput(sel));
            const rs = selectedRows(ctx, sel);
            for (const [k, stage] of STAGES.entries()) {
                for (const state of STATES) {
                    if (state === "moved_on" && k === 5) continue; // nothing after Replied is tracked
                    const s = res.stages[k];
                    const wantLeads = state === "reached" ? s.reached : state === "moved_on" ? s.moved_on : state === "waiting" ? s.waiting : s.ended;
                    const filters = toFilters(sel, stage, state);
                    const list = await outreach.listOutreach(ctx, { filters, limit: 1 });
                    const summary = await outreach.outreachSummary(ctx, { filters });
                    const label = `${ctx.role} ${stage}/${state}`;
                    assert.equal(summary.totals.leads, wantLeads, `${label}: counters total = funnel`);
                    assert.equal(list.total, peopleCount(rs.filter((r) => inState(r, k, state))), `${label}: list total = people`);
                    if (state === "reached") assert.equal(list.total, s.people, `${label}: list total = funnel people`);
                }
            }
            // the cohort alone: Added equals the Outreach counters
            const cohort = await outreach.outreachSummary(ctx, { filters: toFilters(sel) });
            assert.equal(cohort.totals.leads, res.stages[0].reached);
        }
    }, 240_000);

    it("the drill-down rejects what the funnel does not track and unknown values", async () => {
        const bad = (funnelFilter: any) => outreach.listOutreach(admin, { filters: { funnel: funnelFilter }, limit: 1 });
        await assert.rejects(bad({ stage: "meeting_booked" }), /not tracked yet/);
        await assert.rejects(bad({ stage: "replied", state: "moved_on" }), /Nothing after replied/i);
        await assert.rejects(bad({ stage: "nope" }), /Unknown funnel stage/);
        await assert.rejects(bad({ stage: "replied", state: "bogus" }), /state must be/);
        await assert.rejects(bad({ from: "2026-10-01" }), /go together/);
        await assert.rejects(bad({ from: "2026-10-31", to: "2026-10-01", tz: "UTC" }), /must not be after/);
        await assert.rejects(bad({ from: "2026-10-01", to: "2026-10-02", tz: "Mars/Base" }), /IANA/);
    });

    it("tenancy: a campaign or sheet of another workspace is the shared 404, and nothing crosses", async () => {
        await assert.rejects(funnel.runFunnel(admin, { scope: { campaign_id: "fcamp-a2" } }), (e: any) => e.status === 404);
        await assert.rejects(funnel.runFunnel(admin, { scope: { lead_sheet_id: "fsheet-a2" } }), (e: any) => e.status === 404);
        await assert.rejects(funnel.runFunnel(admin, { scope: { campaign_id: "does-not-exist" } }), (e: any) => e.status === 404);
        await assert.rejects(funnel.runFunnel(admin2, { scope: { campaign_id: "fcamp-a1" } }), (e: any) => e.status === 404);
        const [a, b] = await Promise.all([funnel.runFunnel(admin, {}), funnel.runFunnel(admin2, {})]);
        assert.equal(a.meta.total_leads, N1);
        assert.equal(b.meta.total_leads, N2);
        assertStagesEqualOracle(b, rows2, "workspace 2");
        // the drill-down is tenant scoped too
        await assert.rejects(outreach.listOutreach(admin, { filters: { campaign_id: "fcamp-a2", funnel: { stage: "replied" } }, limit: 1 }), (e: any) => e.status === 404);
    });

    it("breakdowns add up to the funnel: by campaign, lead sheet and account", async () => {
        const base = await funnel.runFunnel(admin, {});
        for (const dim of ["campaign", "lead_sheet", "account"] as const) {
            const res = await funnel.runFunnel(admin, { breakdown: dim });
            assert.equal(res.breakdown.dimension, dim);
            for (const [k, key] of STAGES.entries()) {
                const sum = res.breakdown.rows.reduce((n: number, r: any) => n + r.stages[key].reached, 0);
                assert.equal(sum, base.stages[k].reached, `${dim}: ${key} adds up`);
            }
        }
        const byCampaign = await funnel.runFunnel(admin, { breakdown: "campaign" });
        assert.deepEqual(byCampaign.breakdown.rows.map((r: any) => r.label).sort(), ["Campaign A", "Campaign B", "Campaign C"]);
        const a = byCampaign.breakdown.rows.find((r: any) => r.id === "fcamp-a1");
        const oracleA = selectedRows(admin, { campaign: "fcamp-a1" });
        assert.equal(a.leads, oracleA.length);
        assert.equal(a.stages.replied.reached, oracleA.filter((r) => reached(r, 5)).length);
    });

    it("small samples: counts only under 5, directional under 20, a dash for none; never a zero for a stage that is not tracked", async () => {
        const mk = async (id: string, n: number) => {
            await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, ?)`, [`fsheet-${id}`, WS1, id]);
            await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id, created_at) VALUES (?, ?, ?, ?, NOW(3))`, [`fcamp-${id}`, id, WS1, `fsheet-${id}`]);
            const rs: any[] = [];
            for (let i = 0; i < n; i++) rs.push([`00000000-0000-4100-b000-${id === "t3" ? "3" : "1"}${String(i).padStart(11, "0")}`, WS1, `fsheet-${id}`, `p-${id}-${i}`, `S ${i}`, i < Math.ceil(n / 2) ? "connection_sent" : "accepted", new Date(), new Date(), new Date()]);
            await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, created_at, updated_at, sent_date) VALUES ${rs.map(() => "(?,?,?,?,?,?,?,?,?)").join(",")}`, rs.flat());
        };
        await mk("t3", 3);
        await mk("t12", 12);
        const tiny = await funnel.runFunnel(admin, { scope: { campaign_id: "fcamp-t3" } });
        const accepted = tiny.stages[3];
        assert.equal(accepted.step.denominator, 3);
        assert.equal(accepted.step.counts_only, true);
        assert.equal(accepted.step.rate, null, "no percentage under 5");
        assert.equal(tiny.stages[5].step.numerator, 0);
        const mid = await funnel.runFunnel(admin, { scope: { campaign_id: "fcamp-t12" } });
        assert.equal(mid.stages[3].step.denominator, 12);
        assert.equal(mid.stages[3].step.directional, true);
        assert.ok(mid.stages[3].step.rate !== null);
        const empty = await funnel.runFunnel(admin, { scope: { campaign_id: "fcamp-t12" }, from: "2000-01-01", to: "2000-01-02" });
        assert.equal(empty.meta.total_leads, 0);
        assert.equal(empty.stages[1].step.rate, null);
        assert.equal(empty.stages[1].step.denominator, 0);
        assert.equal(empty.insights.length, 0);
        for (const t of ["t3", "t12"]) {
            await execute(`DELETE FROM leads WHERE workspace_id = ? AND lead_sheet_id = ?`, [WS1, `fsheet-${t}`]);
            await execute(`DELETE FROM campaigns WHERE id = ?`, [`fcamp-${t}`]);
            await execute(`DELETE FROM lead_sheets WHERE id = ?`, [`fsheet-${t}`]);
        }
    });

    it("insight: the biggest leak names a real pair with its sample", async () => {
        const res = await funnel.runFunnel(admin, {});
        assert.equal(res.insights.length, 1);
        const leak = res.insights[0];
        assert.equal(leak.kind, "biggest_leak");
        const i = STAGES.indexOf(leak.from_stage);
        assert.ok(i >= 1);
        assert.equal(STAGES[i + 1], leak.to_stage);
        assert.ok(leak.lost > 0 && leak.sample >= 20 && leak.directional === false);
    });

    it("the funnel period equals the oracle at a daylight saving boundary (a 25 hour day)", async () => {
        // sent exactly around local midnight of Sunday 25 Oct 2026 in Berlin (23:30 UTC = 01:30 CET/CEST ambiguity zone)
        const ids = ["x1", "x2", "x3", "x4"];
        const instants = ["2026-10-24T21:59:59.999Z", "2026-10-24T22:00:00.000Z", "2026-10-25T22:59:59.999Z", "2026-10-25T23:00:00.000Z"];
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES ('fsheet-dst', ?, 'dst')`, [WS1]);
        await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id, created_at) VALUES ('fcamp-dst', 'dst', ?, 'fsheet-dst', NOW(3))`, [WS1]);
        for (const [i, id] of ids.entries()) {
            await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, created_at, updated_at, sent_date) VALUES (?,?,?,?,?,?,?,?,?)`, [
                `00000000-0000-4100-c000-00000000000${i}`, WS1, "fsheet-dst", id, id, "connection_sent", new Date(), new Date(), new Date(instants[i]!),
            ]);
        }
        // local day 25 Oct in Berlin = [2026-10-24T22:00Z, 2026-10-25T23:00Z): x2 and x3 only
        const res = await funnel.runFunnel(admin, { scope: { campaign_id: "fcamp-dst" }, from: "2026-10-25", to: "2026-10-25", tz: "Europe/Berlin" });
        assert.equal(res.stages[0].reached, 2);
        assert.equal(res.meta.bounds_utc.from, "2026-10-24T22:00:00.000Z");
        assert.equal(res.meta.bounds_utc.to, "2026-10-25T23:00:00.000Z");
        const list = await outreach.listOutreach(admin, { filters: { campaign_id: "fcamp-dst", funnel: { from: "2026-10-25", to: "2026-10-25", tz: "Europe/Berlin", stage: "request_sent" } }, limit: 10 });
        assert.equal(list.total, 2);
        assert.equal(res.meta.excluded.undated, 0);
        await execute(`DELETE FROM leads WHERE workspace_id = ? AND lead_sheet_id = 'fsheet-dst'`, [WS1]);
        await execute(`DELETE FROM campaigns WHERE id = 'fcamp-dst'`);
        await execute(`DELETE FROM lead_sheets WHERE id = 'fsheet-dst'`);
    });

    it("leads sent before PR 23 (no sent_date) are counted as Request sent (inferred), have no contact date and are reported as undated", async () => {
        const res = await funnel.runFunnel(admin, { from: "2026-09-01", to: "2026-12-31", tz: "UTC" });
        const undatedOracle = rows1.filter((r) => !contacted(r)).length;
        assert.equal(res.meta.excluded.undated, undatedOracle);
        const all = await funnel.runFunnel(admin, {});
        assert.ok(all.stages[2].inferred > 0 && all.stages[2].quality === "inferred");
        assert.ok(all.stages[2].reached > res.stages[2].reached, "undated leads are in the all-time funnel but in no period");
    });

    it("timings: funnel and drill-down on 12,000 leads", async () => {
        const out: Record<string, unknown> = {};
        out["funnel, workspace, all time"] = await time(() => funnel.runFunnel(admin, {}));
        out["funnel, workspace, Berlin October"] = await time(() => funnel.runFunnel(admin, toInput({ per: BERLIN })));
        out["funnel, one campaign (sheet)"] = await time(() => funnel.runFunnel(admin, { scope: { campaign_id: "fcamp-a1" } }));
        out["funnel, by campaign breakdown"] = await time(() => funnel.runFunnel(admin, { breakdown: "campaign" }));
        out["funnel, member (hidden filter)"] = await time(() => funnel.runFunnel(member, {}));
        out["drill-down list, replied/reached, first page"] = await time(() => outreach.listOutreach(admin, { filters: toFilters({}, "replied", "reached"), limit: 50 }));
        out["drill-down list, accepted/waiting + period, first page"] = await time(() => outreach.listOutreach(admin, { filters: toFilters({ per: BERLIN }, "accepted", "waiting"), limit: 50 }));
        out["drill-down counters (outreachSummary), replied/reached"] = await time(() => outreach.outreachSummary(admin, { filters: toFilters({}, "replied", "reached") }));
        const text = `FUNNEL TIMINGS (ms, 12,000 leads in the workspace)\n${JSON.stringify(out, null, 1)}\n`;
        process.stderr.write(text);
        if (process.env.FUNNEL_TIMINGS_FILE) (await import("node:fs")).writeFileSync(process.env.FUNNEL_TIMINGS_FILE, text);
        if (process.env.FUNNEL_ASSERT_TIMING) for (const v of Object.values(out) as any[]) assert.ok(v.median < 300, `median ${v.median} ms`);
    }, 120_000);
});
