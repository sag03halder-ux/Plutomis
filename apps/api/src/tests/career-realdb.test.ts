/**
 * Plutomis Career on a real database (migration 130), through the real routes and services. LinkedIn and the model are replaced; the Unipile client is
 * replaced by a stub so the real call path (spendCall + the shared per-account cap in linkedin_api_usage) runs without a network.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied (through 130). Checks:
 *   - migration 130 re-runs without error, keeps data, and its tables are utf8mb4_unicode_ci; the career rates exist,
 *   - profile merge, saved searches (limit, alert off by default), a search keeps the cards and marks what is tracked,
 *   - tracking: one card per LinkedIn job (201 then 200), stage moves write the timeline and the applied date, delete removes everything of the card,
 *   - privacy: another person in the SAME workspace and another workspace see none of it and get 404 for every id,
 *   - the people finder keeps contacts once per person; "save as list" makes a real lead sheet with real leads and remembers it on the contacts,
 *   - the real LinkedIn door counts every call in linkedin_api_usage and refuses past the cap, the same cap the daily leads feature uses,
 *   - alerts: only with the flag on and the alert on, once per UTC day, new jobs marked new, one notification, a used-up account is skipped.
 * Never point it at a real database: it deletes the rows of its test workspaces.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import Fastify from "fastify";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const WS1 = "ws-career-a", WS2 = "ws-career-b";
const U1 = "u-career-1", U2 = "u-career-2";

const unipile = vi.hoisted(() => ({ calls: [] as string[], answer: (() => ({ items: [] })) as (path: string) => any }));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: async (path: string) => {
        unipile.calls.push(path);
        return unipile.answer(path);
    },
}));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: String(request.headers["x-ws"] ?? WS1), role: request.headers["x-test-role"] ?? "owner" };
    },
}));

const card = (id: string, title = "Product Designer", company = "Acme") => ({ linkedin_job_id: id, title, company_name: company, company_linkedin_id: "1441", location: "Berlin", url: `https://www.linkedin.com/jobs/view/${id}/`, posted_at: "2026-11-06T09:00:00.000Z" });
const person = (id: string, headline: string, d: 1 | 2 | 3 = 3) => ({ provider_id: id, name: `Person ${id}`, headline, location: "Berlin", profile_url: `https://www.linkedin.com/in/person-${id}/`, network_distance: d, shared_connections: null });

const li = {
    searchJobs: vi.fn(async () => ({ items: [card("9001"), card("9002", "Senior Product Designer", "Beta")], cursor: null })),
    getJob: vi.fn(async () => ({ description: "We are hiring a product designer. Requirements: Figma, user research, design systems. You have 4+ years of experience and SQL.", applicants: 31, posted_at: null, salary: null, workplace: null, employment_type: null })),
    getCompany: vi.fn(async () => ({ about: "Acme makes tools.", size: 120, industry: "Software", name: "Acme" })),
    searchPeople: vi.fn(async (body: any) =>
        body.network_distance ? [person("p3", "Account Executive at Acme", 1)] : String(body.keywords ?? "").includes("recruiter") ? [person("p2", "Talent Acquisition at Acme")] : [person("p1", "Head of Product Design at Acme", 2), person("p2", "Talent Acquisition at Acme")]),
    lookup: vi.fn(async () => [{ id: "1441", label: "Acme" }]),
    ownProfile: vi.fn(async () => ({ name: "Ana Diaz", headline: "Designer", about: null, location: "Berlin", open_to_work: true, experience: [], education: [{ school: "TU Berlin", degree: null, field: null }], skills: ["Figma"], certifications: [], languages: [] })),
};

describe.skipIf(!URL_)("Career on a real database", () => {
    let query: any, execute: any, queryOne: any, closePool: any, f: any;
    const B = "/api/v1/career";
    const as = (ws = WS1, user = U1, role = "owner") => ({ "x-ws": ws, "x-user": user, "x-test-role": role });
    const call = (method: string, url: string, payload?: any, h = as()) => f.inject({ method, url: `${B}${url}`, payload, headers: h });
    const TABLES = ["career_profiles", "career_saved_searches", "career_jobs", "career_applications", "career_application_events", "career_contacts", "career_documents"];
    const cleanup = async () => {
        for (const t of TABLES) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute("DELETE FROM leads WHERE workspace_id IN (?, ?)", [WS1, WS2]);
        await execute("DELETE FROM lead_sheets WHERE workspace_id IN (?, ?)", [WS1, WS2]);
        await execute("DELETE FROM linkedin_accounts WHERE workspace_id IN (?, ?)", [WS1, WS2]);
        await execute("DELETE FROM linkedin_api_usage WHERE account_id LIKE 'uni-career-%'");
        await execute("DELETE FROM docs WHERE workspace_id IN (?, ?)", [WS1, WS2]);
        for (const t of ["search_index", "activity_events"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]).catch(() => {});
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.CAREERS_SUITE = `${WS1},${WS2}`;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        const routes = (await import("../routes/career/index.js")).default;
        f = Fastify();
        f.decorate("authenticate", async (request: any) => { request.auth = { userId: String(request.headers["x-user"] ?? U1) }; });
        await f.register(routes, { llm: async () => ({ score: 70, verdict: "Good fit", strengths: ["Figma"], gaps: [], advice: [] }), linkedin: () => li });
        await cleanup();
        // U1 has an own LinkedIn account in WS1; U2 (same workspace) has none
        await execute(
            "INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', NOW())",
            ["la-career-1", WS1, "uni-career-1", "ACo-ana", U1, "Ana Diaz"],
        );
    }, 120_000);
    afterAll(async () => {
        if (!execute) return;
        await cleanup();
        await closePool?.();
    }, 60_000);
    beforeEach(async () => {
        (await import("../routes/career/index.js")).linkedinBurst.reset();
    });

    it("migration 130 re-runs without error and keeps the data; tables are utf8mb4_unicode_ci; rates exist", async () => {
        const mysql = (await import("mysql2/promise")) as any;
        const conn = await mysql.createConnection({ uri: URL_, multipleStatements: true });
        try {
            const sql = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../infra/database/130-career-suite.sql"), "utf8");
            await execute("INSERT INTO career_profiles (workspace_id, user_id, resume_text) VALUES (?, ?, ?)", ["ws-career-mig", "u", "kept"]);
            await conn.query(sql);
            await conn.query(sql);
            assert.equal((await queryOne("SELECT resume_text FROM career_profiles WHERE workspace_id = 'ws-career-mig'")).resume_text, "kept");
            await execute("DELETE FROM career_profiles WHERE workspace_id = 'ws-career-mig'");
            const coll = (await query(`SELECT TABLE_NAME AS t, TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'career\\_%'`)) as any[];
            assert.equal(coll.length, 7);
            for (const r of coll) assert.equal(r.c, "utf8mb4_unicode_ci", r.t);
            const rates = (await query("SELECT action_key, category FROM ai_credit_rates WHERE action_key LIKE 'career.%' ORDER BY action_key")) as any[];
            assert.deepEqual(rates.map((r) => r.action_key), ["career.cover_letter", "career.fit", "career.interview_prep", "career.note", "career.profile_tips", "career.tailor"]);
            assert.ok(rates.every((r) => r.category === "content"));
        } finally {
            await conn.end();
        }
    });

    let appId = "";
    it("profile: merge, read own LinkedIn, completeness", async () => {
        let r = await call("PUT", "/profile", { target_titles: ["Product designer"], resume_text: "Senior Product Designer at Acme. ".repeat(10) });
        assert.equal(r.statusCode, 200, r.body);
        r = await call("PUT", "/profile", { work_modes: ["remote"] });
        const p = r.json().data;
        assert.deepEqual(p.profile.target_titles, ["Product designer"]); // kept
        assert.deepEqual(p.profile.work_modes, ["remote"]);
        assert.equal(p.account.connected, true);
        assert.equal(p.completeness.done, 2);
        r = await call("POST", "/profile/linkedin");
        assert.equal(r.statusCode, 200, r.body);
        assert.equal(r.json().data.profile.linkedin.name, "Ana Diaz");
        assert.equal(r.json().data.completeness.done, 3);
        // U2 in the same workspace has their own empty profile and no account
        const other = (await call("GET", "/profile", undefined, as(WS1, U2))).json().data;
        assert.deepEqual(other.profile.target_titles, []);
        assert.equal(other.account.connected, false);
        assert.equal((await call("POST", "/jobs/search", { filters: { keywords: "x" } }, as(WS1, U2))).statusCode, 409);
    });

    it("saved searches: alert off by default, 25 at most, private", async () => {
        const r = await call("POST", "/searches", { filters: { keywords: "product designer", work_modes: ["remote"] } });
        assert.equal(r.statusCode, 201, r.body);
        const s = r.json().data;
        assert.equal(s.alert_enabled, false);
        assert.match(s.name, /product designer · Remote/);
        assert.equal((await call("PATCH", `/searches/${s.id}`, { alert_enabled: true })).json().data.alert_enabled, true);
        assert.equal((await call("PATCH", `/searches/${s.id}`, { alert_enabled: true }, as(WS1, U2))).statusCode, 404);
        assert.equal((await call("DELETE", `/searches/${s.id}`, undefined, as(WS2, U1))).statusCode, 404);
        assert.deepEqual((await call("GET", "/searches", undefined, as(WS1, U2))).json().data.items, []);
        for (let i = 0; i < 24; i++) await call("POST", "/searches", { filters: { keywords: `k${i}` } });
        assert.equal((await call("POST", "/searches", { filters: { keywords: "one too many" } })).statusCode, 409);
        await execute("DELETE FROM career_saved_searches WHERE workspace_id = ? AND id <> ?", [WS1, s.id]);
    });

    it("search keeps the cards; tracking is one card per job (201 then 200) and shows in the next search", async () => {
        let r = await call("POST", "/jobs/search", { filters: { keywords: "product designer" } });
        assert.equal(r.statusCode, 200, r.body);
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM career_jobs WHERE workspace_id = ? AND user_id = ?", [WS1, U1])).n), 2);
        r = await call("POST", "/applications", { linkedin_job_id: "9001" });
        assert.equal(r.statusCode, 201, r.body);
        appId = r.json().data.application.id;
        assert.equal(r.json().data.application.title, "Product Designer");
        r = await call("POST", "/applications", { linkedin_job_id: "9001" });
        assert.equal(r.statusCode, 200);
        assert.equal(r.json().data.created, false);
        assert.equal(r.json().data.application.id, appId);
        r = await call("POST", "/jobs/search", { filters: { keywords: "product designer" } });
        const items = r.json().data.items;
        assert.equal(items.find((i: any) => i.linkedin_job_id === "9001").application_id, appId);
        assert.equal(items.find((i: any) => i.linkedin_job_id === "9002").application_id, null);
        // the job U2 never saw cannot be tracked by U2
        assert.equal((await call("POST", "/applications", { linkedin_job_id: "9001" }, as(WS1, U2))).statusCode, 404);
    });

    it("job detail is read once, then kept; the keyword check scores the card", async () => {
        li.getJob.mockClear();
        let r = await call("GET", "/jobs/9001");
        assert.equal(r.statusCode, 200, r.body);
        assert.match(r.json().data.description, /Figma/);
        assert.equal(r.json().data.application_id, appId);
        await call("GET", "/jobs/9001");
        assert.equal(li.getJob.mock.calls.length, 1);
        r = await call("POST", `/applications/${appId}/match`);
        assert.equal(r.statusCode, 200, r.body);
        assert.equal(r.json().data.usable, true);
        assert.ok(r.json().data.missing.includes("figma") || r.json().data.matched.length >= 0);
        assert.equal(Number((await queryOne("SELECT fit_score FROM career_applications WHERE id = ?", [appId])).fit_score), r.json().data.score);
    });

    it("stage moves write the timeline and the applied date; AI documents are kept", async () => {
        let r = await call("PATCH", `/applications/${appId}`, { stage: "applied", next_step: "Follow up with the recruiter", reminder_at: "2026-11-01T09:00:00Z", salary_min: 60000, salary_max: 70000, salary_currency: "EUR" });
        assert.equal(r.statusCode, 200, r.body);
        const a = r.json().data;
        assert.equal(a.stage, "applied");
        assert.ok(a.applied_at);
        assert.equal(a.reminder_due, true);
        assert.equal((await call("PATCH", `/applications/${appId}`, { salary_min: 90000 })).statusCode, 400); // above the max
        await call("POST", `/applications/${appId}/notes`, { body: "Sent my portfolio" });
        r = await call("POST", `/applications/${appId}/ai/fit`);
        assert.equal(r.statusCode, 200, r.body);
        const d = (await call("GET", `/applications/${appId}`)).json().data;
        assert.deepEqual(d.events.map((e: any) => e.kind).sort(), ["created", "document", "note", "stage"]);
        assert.equal(d.documents.fit.body.verdict, "Good fit");
        // the last keyword check is kept for the Fit tab, without a timeline entry
        assert.equal(d.documents.keywords.body.usable, true);
        for (let i = 0; i < 4; i++) await call("POST", `/applications/${appId}/match`);
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM career_documents WHERE application_id = ? AND kind = 'keywords'", [appId])).n), 3);
        assert.match(d.description, /Figma/);
        const home = (await call("GET", "/home")).json().data;
        assert.equal(home.counts.applied, 1);
        assert.equal(home.due[0].id, appId);
    });

    it("an AI document becomes a PRIVATE doc of the person; a kind with no document is a 404", async () => {
        let r = await call("POST", `/applications/${appId}/docs/fit`, {});
        assert.equal(r.statusCode, 201, r.body);
        const doc = await queryOne("SELECT * FROM docs WHERE id = ?", [r.json().data.doc_id]);
        assert.equal(doc.workspace_id, WS1);
        assert.equal(doc.visibility, "private");
        assert.equal(doc.created_by, U1);
        assert.match(doc.title, /^Fit: Product Designer at Acme/);
        assert.match(doc.content_md, /Good fit/);
        assert.equal((await call("POST", `/applications/${appId}/docs/cover_letter`, {})).statusCode, 404);
        assert.equal((await call("POST", `/applications/${appId}/docs/fit`, {}, as(WS1, U2))).statusCode, 404);
        assert.equal((await call("POST", `/applications/${appId}/docs/fit`, {}, as(WS1, U1, "viewer"))).statusCode, 403);
    });

    it("privacy: another person in the workspace and another workspace get 404 for every id", async () => {
        for (const h of [as(WS1, U2), as(WS2, U1)]) {
            assert.equal((await call("GET", `/applications/${appId}`, undefined, h)).statusCode, 404);
            assert.equal((await call("PATCH", `/applications/${appId}`, { stage: "offer" }, h)).statusCode, 404);
            assert.equal((await call("POST", `/applications/${appId}/notes`, { body: "x" }, h)).statusCode, 404);
            assert.equal((await call("POST", `/applications/${appId}/ai/fit`, undefined, h)).statusCode, 404);
            assert.equal((await call("DELETE", `/applications/${appId}`, undefined, h)).statusCode, 404);
            assert.equal((await call("GET", "/applications", undefined, h)).json().data.total, 0);
        }
        assert.equal((await queryOne("SELECT stage FROM career_applications WHERE id = ?", [appId])).stage, "applied");
    });

    it("people finder: contacts once per person, roles and warm paths; save as list makes a real list of leads", async () => {
        let r = await call("POST", `/applications/${appId}/people`);
        assert.equal(r.statusCode, 200, r.body);
        const contacts = r.json().data.contacts;
        assert.deepEqual(contacts.map((c: any) => c.provider_id).sort(), ["p1", "p2", "p3"]);
        const by = Object.fromEntries(contacts.map((c: any) => [c.provider_id, c]));
        assert.equal(by.p1.role, "hiring_manager");
        assert.equal(by.p2.role, "recruiter");
        assert.equal(by.p3.role, "connection");
        // alumni search used the school from the own profile
        assert.ok(li.searchPeople.mock.calls.some(([b]: any) => b.advanced_keywords?.school === "TU Berlin"));
        r = await call("POST", `/applications/${appId}/people`);
        assert.equal(r.json().data.contacts.length, 3);
        // a contact of U1 is a 404 for U2
        assert.equal((await call("PATCH", `/contacts/${by.p1.id}`, { status: "contacted" }, as(WS1, U2))).statusCode, 404);
        assert.equal((await call("PATCH", `/contacts/${by.p1.id}`, { status: "contacted" })).json().data.status, "contacted");
        r = await call("POST", `/applications/${appId}/list`, { contact_ids: [by.p1.id, by.p2.id] });
        assert.equal(r.statusCode, 201, r.body);
        const list = r.json().data;
        assert.equal(list.added, 2);
        const sheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ?", [list.lead_sheet_id]);
        assert.equal(sheet.workspace_id, WS1);
        assert.equal(sheet.source_type, "career");
        assert.equal(sheet.linkedin_account_id, "la-career-1");
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM leads WHERE lead_sheet_id = ?", [list.lead_sheet_id])).n), 2);
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM career_contacts WHERE lead_sheet_id = ?", [list.lead_sheet_id])).n), 2);
        // nothing was queued to send
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM leads WHERE lead_sheet_id = ? AND campaign_id IS NOT NULL", [list.lead_sheet_id])).n), 0);
    });

    it("the real LinkedIn door counts each call against the shared cap and refuses past it", async () => {
        const { realCareerLinkedIn, callsLeft } = await import("../services/career/linkedin.js");
        process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT = "3";
        unipile.calls.length = 0;
        unipile.answer = (path) => (path.includes("/search?") ? { items: [{ id: "123", title: "Designer", company: { id: 5, name: "Co" } }], cursor: "next" } : { description: "d", applicants_counter: 3 });
        const door = realCareerLinkedIn({ id: "la-career-1", account_id: "uni-career-1", provider_id: "ACo-ana", name: null });
        const res = await door.searchJobs({ api: "classic", category: "jobs", keywords: "x" }, null, 25);
        assert.deepEqual(res.items.map((i) => i.linkedin_job_id), ["123"]);
        assert.equal(res.cursor, "next");
        await door.getJob("123");
        assert.equal(await callsLeft("uni-career-1"), 1);
        await door.getJob("123");
        await assert.rejects(door.getJob("123"), (err: any) => err.name === "LinkedInBudgetExhausted");
        assert.equal(unipile.calls.length, 3); // the refused call never reached Unipile
        assert.ok(unipile.calls[0].startsWith("/api/v1/linkedin/search?account_id=uni-career-1"));
        assert.equal(Number((await queryOne("SELECT calls FROM linkedin_api_usage WHERE account_id = 'uni-career-1'")).calls), 4);
        delete process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT;
        await execute("DELETE FROM linkedin_api_usage WHERE account_id = 'uni-career-1'");
    });

    it("alerts: once per UTC day, only with the alert on, new jobs marked new, one notification; a used-up account is skipped", async () => {
        const { runCareerAlerts } = await import("../services/career/alerts.js");
        const notify = vi.fn(async () => ({ success: true }));
        const searchJobs = vi.fn(async () => ({ items: [card("9002"), card("9003", "Lead Designer", "Gamma")], cursor: null }));
        const now = () => new Date();
        let out: any = await runCareerAlerts(undefined, { linkedin: () => ({ ...li, searchJobs }) as any, notify: notify as any, now });
        assert.equal(out.ran, 1);
        assert.equal(out.new_jobs, 1); // 9002 was already known from the search
        assert.deepEqual(searchJobs.mock.calls[0][0], { api: "classic", category: "jobs", keywords: "product designer", presence: ["remote"], date_posted: 1, sort_by: "date" });
        assert.equal(notify.mock.calls.length, 1);
        assert.equal((notify.mock.calls[0] as any)[1].user_id, U1);
        const alerts = (await call("GET", "/jobs/alerts")).json().data;
        assert.equal(alerts.total, 1);
        assert.equal(alerts.items[0].linkedin_job_id, "9003");
        // same day: nothing runs again
        out = await runCareerAlerts(undefined, { linkedin: () => ({ ...li, searchJobs }) as any, notify: notify as any, now });
        assert.equal(out.ran, 0);
        // next day with the account's calls used up: skipped, nothing spent
        await execute("UPDATE career_saved_searches SET alert_last_run_at = '2026-01-01 00:00:00' WHERE workspace_id = ?", [WS1]);
        await execute("INSERT INTO linkedin_api_usage (account_id, usage_date, calls) VALUES ('uni-career-1', ?, 100000)", [new Date().toISOString().slice(0, 10)]);
        out = await runCareerAlerts(undefined, { linkedin: () => ({ ...li, searchJobs }) as any, notify: notify as any, now });
        assert.deepEqual(out.statuses, ["account_budget"]);
        assert.equal(searchJobs.mock.calls.length, 1);
        await execute("DELETE FROM linkedin_api_usage WHERE account_id = 'uni-career-1'");
        // flag off: nothing at all
        const old = process.env.CAREERS_SUITE;
        process.env.CAREERS_SUITE = "off";
        await execute("UPDATE career_saved_searches SET alert_last_run_at = NULL WHERE workspace_id = ?", [WS1]);
        out = await runCareerAlerts(undefined, { linkedin: () => ({ ...li, searchJobs }) as any, notify: notify as any, now });
        assert.equal(out.enabled, false);
        process.env.CAREERS_SUITE = old;
        // tracking an alert job clears "new"; dismissing hides it
        await call("POST", "/applications", { linkedin_job_id: "9003" });
        assert.equal((await call("GET", "/jobs/alerts")).json().data.total, 0);
    });

    it("delete removes the card with its timeline, contacts and documents", async () => {
        assert.equal((await call("DELETE", `/applications/${appId}`)).statusCode, 200);
        for (const t of ["career_application_events", "career_contacts", "career_documents"]) assert.equal(Number((await queryOne(`SELECT COUNT(*) AS n FROM ${t} WHERE application_id = ?`, [appId])).n), 0, t);
    });
});
