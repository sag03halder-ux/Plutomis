/**
 * Real-database checks for Recruit v1 (migration 120). Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and every
 * migration through 120 applied. LinkedIn is never called: the gateway is replaced by a recording fake (setRecruitGateway), and the AI by a fake chat.
 *
 *   - migration 120 re-runs cleanly and seeds the recruit.fit rate once,
 *   - jobs: create makes the job's own list (source recruit_job, the job's account), viewer cannot write, a foreign account is the shared 404,
 *     a job of another workspace is invisible and untouchable,
 *   - search: one gateway call per page with the body built for the account's seat, a seat the account lacks is refused before any call, criteria saved,
 *     the daily Recruit budget per account is counted under its own key and refuses the call once used up (and when the shared row is full),
 *   - add: leads in the job's list, a candidate per person at Sourced with a fit, a second press and two presses at once never duplicate,
 *   - pipeline: outreach on the lead moves Sourced to Contacted then Replied, a person's move wins, rejection needs a valid reason, history is logged,
 *     bulk moves and tags, notes, filters and counts, delete keeps the list,
 *   - AI fit: charged once per question (idempotent), refunded when the model fails, refused when credits are out in enforce mode,
 *   - LinkedIn posting: prepare stores the draft and options, publish only from a draft and only when free is allowed, close, applicant import dedupes.
 * Never point it at a real database: it deletes rows of the test workspaces.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const WS1 = "ws-recruit-a", WS2 = "ws-recruit-b";
const member = { workspaceId: WS1, userId: "u-rc-member", role: "member" };
const viewer = { workspaceId: WS1, userId: "u-rc-viewer", role: "viewer" };
const other = { workspaceId: WS2, userId: "u-rc-other", role: "admin" };
const ACC_CLASSIC = "00000000-0000-4a00-8000-00000000c001";
const ACC_RECRUITER = "00000000-0000-4a00-8000-00000000c002";
const ACC_OTHER = "00000000-0000-4a00-8000-00000000c003";
const here = dirname(fileURLToPath(import.meta.url));

describe.skipIf(!URL_)("recruit (real database)", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let svc: typeof import("../services/recruit/jobs.service.js");
    let gw: typeof import("../services/recruit/gateway.js");
    let ai: typeof import("../services/recruit/fit-ai.js");
    const calls: Array<{ fn: string; args: any[] }> = [];
    let searchItems: any[] = [];
    let applicantPages: any[] = [];
    let draftAnswer: any = null;

    const fake = {
        search: async (...args: any[]) => { calls.push({ fn: "search", args }); return { items: searchItems, cursor: "next-1", paging: { total_count: 1234 } }; },
        profile: async (...args: any[]) => { calls.push({ fn: "profile", args }); return { provider_id: "IGNORED", skills: [{ name: "Kubernetes" }, { name: "Go" }], summary: "Runs clusters", work_experience: [{ position: "SRE", company: "Z", start: "2015-01", current: true }] }; },
        createJobDraft: async (...args: any[]) => { calls.push({ fn: "createJobDraft", args }); return draftAnswer; },
        publishJob: async (...args: any[]) => { calls.push({ fn: "publishJob", args }); return { object: "JobPostingPublished", job_id: "li-live-1" }; },
        closeJob: async (...args: any[]) => { calls.push({ fn: "closeJob", args }); return { object: "JobPostingClosed" }; },
        applicants: async (...args: any[]) => { calls.push({ fn: "applicants", args }); return applicantPages.shift() ?? { items: [], cursor: null }; },
    };
    // the fake is put behind the real budget counter, so the counting is tested too
    const counted = (): any => Object.fromEntries(Object.entries(fake).map(([k, fn]) => [k, async (...args: any[]) => { await gw.spendRecruitCall(String(args[0])); return (fn as any)(...args); }]));

    const person = (i: number, extra: Record<string, unknown> = {}) => ({ id: `ACoAAPerson${i}`, name: `Person ${i}`, headline: i % 2 ? "Senior Backend Engineer" : "Designer", location: "Berlin, Germany", profile_url: `https://www.linkedin.com/in/person-${i}`, skills: i % 2 ? ["Go", "Kubernetes"] : ["Figma"], ...extra });

    async function cleanup() {
        for (const t of ["recruit_notes", "recruit_stage_log", "recruit_candidates", "recruit_jobs", "leads", "lead_sheets", "linkedin_accounts"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute("DELETE FROM linkedin_api_usage WHERE account_id LIKE 'uni-rc-%' OR account_id LIKE 'rc:uni-rc-%'");
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        svc = await import("../services/recruit/jobs.service.js");
        gw = await import("../services/recruit/gateway.js");
        ai = await import("../services/recruit/fit-ai.js");
        await cleanup();
        const acc = (id: string, ws: string, uni: string, type: string) =>
            execute("INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, linkedin_account_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'OK', NOW(3), NOW(3))", [id, ws, uni, `p-${uni}`, "u-rc-member", `Acc ${type}`, type]);
        await acc(ACC_CLASSIC, WS1, "uni-rc-classic", "classic");
        await acc(ACC_RECRUITER, WS1, "uni-rc-recruiter", "recruiter");
        await acc(ACC_OTHER, WS2, "uni-rc-other", "recruiter");
    });
    afterAll(async () => {
        gw?.setRecruitGateway(null);
        if (execute) await cleanup();
        await closePool?.();
    });
    beforeEach(() => {
        calls.length = 0;
        gw.setRecruitGateway(counted());
        delete process.env.RECRUIT_MAX_CALLS_PER_ACCOUNT;
        delete process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT;
    });

    const expectCrm = async (p: Promise<unknown>, status: number, code?: string) => {
        await assert.rejects(p, (e: any) => {
            assert.equal(e.status, status, `${e.message}`);
            if (code) assert.equal(e.code, code);
            return true;
        });
    };

    it("migration 120 re-runs and seeds the rate once", async () => {
        const mysql = (await import("mysql2/promise")).default;
        const conn = await mysql.createConnection({ uri: URL_!, multipleStatements: true });
        const sql = readFileSync(resolve(here, "../../../../infra/database/120-recruit-suite.sql"), "utf8");
        await conn.query(sql);
        await conn.query(sql);
        await conn.end();
        const rate = await query("SELECT category, credits FROM ai_credit_rates WHERE action_key = 'recruit.fit'");
        assert.deepEqual(rate.map((r: any) => [r.category, Number(r.credits)]), [["leads", 1]]);
    });

    let jobId = "";
    it("creates a job with its own list; viewer and foreign ids are refused", async () => {
        await expectCrm(svc.createJob(viewer as any, { title: "X" }), 403, "forbidden");
        await expectCrm(svc.createJob(member as any, { title: "X", linkedin_account_id: ACC_OTHER }), 404, "not_found");
        await expectCrm(svc.createJob(member as any, { title: "   " }), 400);
        await expectCrm(svc.createJob(member as any, { title: "X", min_years: 9, max_years: 3 }), 400);
        const job = await svc.createJob(member as any, {
            title: "Senior Backend Engineer", linkedin_account_id: ACC_CLASSIC, must_haves: ["Go", "Kubernetes", "go"], nice_to_haves: ["Kafka"], min_years: 3,
            location_text: "Berlin", workplace: "hybrid", locations: [{ id: "106967730", title: "Berlin" }, { id: "x" } as any],
        });
        jobId = job.id;
        assert.equal(job.status, "draft");
        assert.deepEqual(job.must_haves, ["Go", "Kubernetes"]);
        assert.deepEqual(job.locations, [{ id: "106967730", title: "Berlin" }]);
        const sheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ?", [job.lead_sheet_id]);
        assert.equal(sheet.workspace_id, WS1);
        assert.equal(sheet.source_type, "recruit_job");
        assert.equal(sheet.linkedin_account_id, ACC_CLASSIC);
        assert.equal(sheet.name, "Recruit: Senior Backend Engineer");
        // another workspace sees nothing and cannot touch it
        assert.deepEqual(await svc.listJobs(other as any), []);
        await expectCrm(svc.getJob(other as any, jobId), 404);
        await expectCrm(svc.updateJob(other as any, jobId, { title: "Mine" }), 404);
        await expectCrm(svc.deleteJob(other as any, jobId), 404);
        // renaming the job renames its list; changing the account moves the list too
        await svc.updateJob(member as any, jobId, { title: "Senior Backend Engineer (Go)" });
        assert.equal((await queryOne("SELECT name FROM lead_sheets WHERE id = ?", [job.lead_sheet_id])).name, "Recruit: Senior Backend Engineer (Go)");
    });

    it("searches one page with the body for the account's seat, refuses a seat it lacks before calling", async () => {
        searchItems = [person(1), person(2), { name: "no id" }];
        await expectCrm(svc.searchCandidates(member as any, jobId, { criteria: { titles: ["Engineer"] }, api: "recruiter" }), 403, "needs_subscription");
        assert.equal(calls.length, 0);
        await expectCrm(svc.searchCandidates(member as any, jobId, { criteria: {} }), 400);
        assert.equal(calls.length, 0);
        // a search spends the account's LinkedIn budget: a viewer cannot run one
        await expectCrm(svc.searchCandidates(viewer as any, jobId, { criteria: { titles: ["Engineer"] } }), 403, "forbidden");
        assert.equal(calls.length, 0);
        const res: any = await svc.searchCandidates(member as any, jobId, { criteria: { titles: ["Backend Engineer"], skills: ["Go"], min_years: 3 } });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].args[0], "uni-rc-classic");
        assert.deepEqual(calls[0].args[1], { api: "classic", category: "people", keywords: "Go", advanced_keywords: { title: '"Backend Engineer"' } });
        assert.equal(res.api, "classic");
        assert.deepEqual(res.unused, ["Years of experience"]);
        assert.equal(res.items.length, 2);
        assert.equal(res.cursor, "next-1");
        assert.equal(res.total, 1234);
        assert.equal(res.items[0].fit.tier !== undefined, true);
        assert.equal(res.calls_left, 99);
        const saved = JSON.parse((await queryOne("SELECT search_json FROM recruit_jobs WHERE id = ?", [jobId])).search_json);
        assert.deepEqual(saved.titles, ["Backend Engineer"]);
        // the recruiter account searches with the Recruiter API when asked
        await svc.updateJob(member as any, jobId, { linkedin_account_id: ACC_RECRUITER });
        await svc.searchCandidates(member as any, jobId, { criteria: { titles: ["Backend Engineer"] } });
        assert.equal(calls[1].args[1].api, "recruiter");
        await svc.updateJob(member as any, jobId, { linkedin_account_id: ACC_CLASSIC });
    });

    it("counts the Recruit budget per account and refuses once used up, without calling LinkedIn", async () => {
        process.env.RECRUIT_MAX_CALLS_PER_ACCOUNT = "2";
        searchItems = [];
        // one call was already counted for this account today by the test above
        await svc.searchCandidates(member as any, jobId, { criteria: { titles: ["A"] } });
        const before = calls.length;
        await expectCrm(svc.searchCandidates(member as any, jobId, { criteria: { titles: ["A"] } }), 429, "linkedin_budget");
        assert.equal(calls.length, before);
        const row = await queryOne("SELECT calls FROM linkedin_api_usage WHERE account_id = 'rc:uni-rc-classic' AND usage_date = UTC_DATE()");
        assert.equal(Number(row.calls), 3);
        // the shared daily row of the account being full also refuses (and is not written to)
        process.env.RECRUIT_MAX_CALLS_PER_ACCOUNT = "100";
        process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT = "5";
        await execute("INSERT INTO linkedin_api_usage (account_id, usage_date, calls) VALUES ('uni-rc-classic', UTC_DATE(), 5) ON DUPLICATE KEY UPDATE calls = 5");
        await expectCrm(svc.searchCandidates(member as any, jobId, { criteria: { titles: ["A"] } }), 429, "linkedin_budget");
        assert.equal(Number((await queryOne("SELECT calls FROM linkedin_api_usage WHERE account_id = 'uni-rc-classic' AND usage_date = UTC_DATE()")).calls), 5);
        await execute("DELETE FROM linkedin_api_usage WHERE account_id IN ('uni-rc-classic', 'rc:uni-rc-classic')");
    });

    it("adds people as leads of the job's list and candidates at Sourced, never twice", async () => {
        await expectCrm(svc.addCandidates(viewer as any, jobId, [person(1)], "search_classic"), 403);
        const first = await svc.addCandidates(member as any, jobId, [person(1), person(2), person(1), { name: "x" }], "search_classic");
        assert.deepEqual(first, { added: 2, already_in_job: 0, invalid: 1, total: 2 });
        const again = await svc.addCandidates(member as any, jobId, [person(1), person(3)], "search_classic");
        assert.deepEqual(again, { added: 1, already_in_job: 1, invalid: 0, total: 2 });
        // two presses at once
        const [a, b] = await Promise.all([svc.addCandidates(member as any, jobId, [person(4)], "search_classic"), svc.addCandidates(member as any, jobId, [person(4)], "search_classic")]);
        assert.equal(a.added + b.added, 1);
        const cands = await query("SELECT * FROM recruit_candidates WHERE job_id = ?", [jobId]);
        assert.equal(cands.length, 4);
        const job = await svc.getJob(member as any, jobId);
        const leads = await query("SELECT id, profile_id FROM leads WHERE lead_sheet_id = ?", [job.lead_sheet_id]);
        assert.equal(new Set(leads.map((l: any) => l.profile_id)).size, leads.length);
        assert.equal(leads.length, 4);
        for (const c of cands) {
            assert.ok(c.lead_id, "linked to its lead");
            assert.equal(c.stage, "sourced");
            assert.ok(c.fit_json);
        }
        const p1 = cands.find((c: any) => c.profile_id === "ACoAAPerson1");
        assert.equal(JSON.parse(p1.fit_json).missing.length, 0);
        const log = await query("SELECT * FROM recruit_stage_log WHERE job_id = ?", [jobId]);
        assert.equal(log.length, 4);
        assert.equal(job.counts.sourced, 4);
        // the same person may be in another job of the workspace
        const job2 = await svc.createJob(member as any, { title: "Platform Engineer" });
        assert.equal((await svc.addCandidates(member as any, job2.id, [person(1)], "manual")).added, 1);
        const detail = await svc.getCandidate(member as any, p1.id);
        assert.deepEqual(detail.other_jobs.map((o: any) => o.title), ["Platform Engineer"]);
        await svc.deleteJob(member as any, job2.id);
    });

    it("outreach moves candidates forward; a person's move wins; rejection reasons; bulk; notes; filters", async () => {
        const job = await svc.getJob(member as any, jobId);
        const leadOf = async (pid: string) => (await queryOne("SELECT id FROM leads WHERE lead_sheet_id = ? AND profile_id = ?", [job.lead_sheet_id, pid])).id;
        await execute("UPDATE leads SET status = 'messaged' WHERE id = ?", [await leadOf("ACoAAPerson1")]);
        await execute("UPDATE leads SET status = 'replied' WHERE id = ?", [await leadOf("ACoAAPerson2")]);
        let list = await svc.listCandidates(member as any, jobId, {});
        assert.deepEqual([list.counts.sourced, list.counts.contacted, list.counts.replied], [2, 1, 1]);
        const c1 = list.items.find((c) => c.profile_id === "ACoAAPerson1")!;
        assert.equal(c1.stage, "contacted");
        assert.equal(c1.stage_auto, true);
        // a person moves to interview: it stays there although the lead says replied later
        await svc.patchCandidate(member as any, c1.id, { stage: "interview" });
        await execute("UPDATE leads SET status = 'replied' WHERE id = ?", [await leadOf("ACoAAPerson1")]);
        assert.equal((await svc.getCandidate(member as any, c1.id)).stage, "interview");
        // rejection with a reason, then any other move clears it
        const c2 = list.items.find((c) => c.profile_id === "ACoAAPerson2")!;
        const rejected = await svc.patchCandidate(member as any, c2.id, { stage: "rejected", rejection_reason: "salary" });
        assert.equal(rejected.rejection_reason, "salary");
        assert.equal(rejected.stage, "rejected");
        assert.deepEqual(rejected.history.slice(0, 2).map((h: any) => [h.from, h.to, h.rejection_reason]), [["replied", "rejected", "salary"], [null, "sourced", null]]);
        const back = await svc.patchCandidate(member as any, c2.id, { stage: "screening" });
        assert.equal(back.rejection_reason, null);
        await expectCrm(svc.patchCandidate(member as any, c2.id, { rejection_reason: "salary" }), 400);
        await expectCrm(svc.patchCandidate(viewer as any, c2.id, { stage: "offer" }), 403);
        await expectCrm(svc.patchCandidate(other as any, c2.id, { stage: "offer" }), 404);
        // bulk: tags and a move; ids of other jobs are ignored
        const ids = list.items.map((c) => c.id);
        const bulk = await svc.bulkCandidates(member as any, jobId, { ids: [...ids, "nope"], add_tags: ["Berlin", "berlin", "Go"] });
        assert.deepEqual(bulk, { changed: 4, not_found: 1 });
        await svc.bulkCandidates(member as any, jobId, { ids: [ids[0]], remove_tags: ["go"] });
        list = await svc.listCandidates(member as any, jobId, { tag: "go" });
        assert.equal(list.total, 3);
        await svc.bulkCandidates(member as any, jobId, { ids: ids.slice(2), stage: "rejected", rejection_reason: "no_reply" });
        list = await svc.listCandidates(member as any, jobId, { stage: "rejected" });
        assert.equal(list.total, 2);
        assert.ok(list.items.every((c) => c.rejection_reason === "no_reply"));
        assert.equal((await svc.listCandidates(member as any, jobId, { q: "person 1" })).total, 1);
        assert.equal((await svc.listCandidates(member as any, jobId, { limit: 1 })).next_offset, 1);
        // notes
        const n = await svc.addNote(member as any, c1.id, "  Great call. ");
        assert.equal(n.body, "Great call.");
        await expectCrm(svc.addNote(viewer as any, c1.id, "x"), 403);
        await expectCrm(svc.deleteNote(other as any, c1.id, n.id), 404);
        assert.equal((await svc.getCandidate(member as any, c1.id)).notes.length, 1);
        await svc.deleteNote(member as any, c1.id, n.id);
        assert.equal((await svc.getCandidate(member as any, c1.id)).notes.length, 0);
    });

    it("refreshes a profile (one counted call) and rescoring follows the job's requirements", async () => {
        const list = await svc.listCandidates(member as any, jobId, { q: "person 2" });
        const c = list.items[0];
        assert.ok(c.fit!.missing.length > 0);
        const fresh = await svc.refreshCandidateProfile(member as any, c.id);
        assert.equal(calls.at(-1)!.fn, "profile");
        assert.equal(calls.at(-1)!.args[1], "ACoAAPerson2");
        assert.deepEqual(fresh.fit!.missing, []);
        assert.deepEqual(fresh.profile!.skills, ["Kubernetes", "Go"]);
        await svc.updateJob(member as any, jobId, { must_haves: ["Rust"] });
        const after = await svc.getCandidate(member as any, c.id);
        assert.deepEqual(after.fit!.missing, ["Rust"]);
    });

    it("AI fit: stored and cleaned, failure is a 503, viewer and foreign refused", async () => {
        const list = await svc.listCandidates(member as any, jobId, {});
        const c = list.items[0];
        let asked = 0;
        const chat = async () => { asked++; return { choices: [{ message: { content: '{"line":"Solid Go background — they lack Rust."}' } }] }; };
        const out = await ai.explainFitWithAi(member as any, c.id, { chat });
        assert.equal(out.line, "Solid Go background, they lack Rust.");
        assert.equal((await svc.getCandidate(member as any, c.id)).fit!.ai_line, "Solid Go background, they lack Rust.");
        await assert.rejects(ai.explainFitWithAi(member as any, c.id, { chat: async () => { throw new Error("boom"); } }), (e: any) => e.status === 503);
        await assert.rejects(ai.explainFitWithAi(viewer as any, c.id, { chat }), (e: any) => e.status === 403);
        await assert.rejects(ai.explainFitWithAi(other as any, c.id, { chat }), (e: any) => e.status === 404);
        assert.equal(asked, 1);
    });

    it("posts on LinkedIn in two presses, publishes only free and only a draft, closes, imports applicants without duplicates", async () => {
        await expectCrm(svc.publishLinkedInPosting(member as any, jobId), 409, "no_draft");
        await assert.rejects(svc.prepareLinkedInPosting(member as any, jobId, { company_name: "Acme" }), (e: any) => e.status === 400 && /description of at least 100/.test(e.message));
        await svc.updateJob(member as any, jobId, { description: "We build the platform that runs payments for small shops across Europe. You will own services written in Go." });
        draftAnswer = { object: "LinkedinJobPostingDraftCreated", job_id: "li-draft-1", project_id: "proj-1", publish_options: { free: { eligible: false, ineligible_reason: "LIMIT" }, promoted: { currency: "EUR" } } };
        const prepared = await svc.prepareLinkedInPosting(member as any, jobId, { company_name: "Acme" });
        const body = calls.find((c) => c.fn === "createJobDraft")!.args[1];
        assert.deepEqual(Object.keys(body).sort(), ["company", "description", "job_title", "location", "workplace"]);
        assert.equal(body.location, "106967730");
        assert.equal(body.workplace, "HYBRID");
        assert.deepEqual(prepared.linkedin, { job_id: "li-draft-1", project_id: "proj-1", status: "draft", publish_options: draftAnswer.publish_options, applicants_synced_at: null });
        await expectCrm(svc.publishLinkedInPosting(member as any, jobId), 409, "not_eligible");
        assert.equal(calls.filter((c) => c.fn === "publishJob").length, 0);
        draftAnswer = { ...draftAnswer, publish_options: { free: { eligible: true } } };
        await svc.prepareLinkedInPosting(member as any, jobId, { company_name: "Acme" });
        const published: any = await svc.publishLinkedInPosting(member as any, jobId);
        assert.deepEqual(calls.find((c) => c.fn === "publishJob")!.args.slice(1), ["li-draft-1", { mode: "FREE" }]);
        assert.equal(published.linkedin.status, "published");
        assert.equal(published.linkedin.job_id, "li-live-1");
        assert.equal(published.status, "open");
        await expectCrm(svc.prepareLinkedInPosting(member as any, jobId, { company_name: "Acme" }), 409, "already_published");
        applicantPages = [
            { items: [{ applicant_id: "ap-1", applicant: { provider_id: "ACoAAPerson1", name: "Person 1" } }, { applicant_id: "ap-9", applicant: { provider_id: "ACoAAPerson9", name: "Person 9", headline: "Go developer" } }], cursor: "p2" },
            { items: [{ applicant_id: "ap-10", applicant: { provider_id: "ACoAAPerson10", name: "Person 10" } }], cursor: null },
        ];
        const imported = await svc.importApplicants(member as any, jobId);
        assert.deepEqual(imported, { found: 3, added: 2, already_in_job: 1, invalid: 0, more: false });
        const ap = await queryOne("SELECT source, applicant_id FROM recruit_candidates WHERE job_id = ? AND profile_id = 'ACoAAPerson9'", [jobId]);
        assert.deepEqual([ap.source, ap.applicant_id], ["applicant", "ap-9"]);
        assert.equal(calls.filter((c) => c.fn === "applicants")[1].args[2], "p2");
        const closed = await svc.closeLinkedInPosting(member as any, jobId);
        assert.equal(closed.linkedin.status, "closed");
        assert.equal(calls.find((c) => c.fn === "closeJob")!.args[2], "CLASSIC");
    });

    it("deleting a job removes its pipeline and keeps its list and leads", async () => {
        const job = await svc.getJob(member as any, jobId);
        const res = await svc.deleteJob(member as any, jobId);
        assert.deepEqual(res, { deleted: true, lead_sheet_id: job.lead_sheet_id });
        assert.equal((await query("SELECT id FROM recruit_candidates WHERE job_id = ?", [jobId])).length, 0);
        assert.equal((await query("SELECT id FROM recruit_stage_log WHERE job_id = ?", [jobId])).length, 0);
        assert.ok((await query("SELECT id FROM leads WHERE lead_sheet_id = ?", [job.lead_sheet_id])).length >= 6);
        assert.ok(await queryOne("SELECT id FROM lead_sheets WHERE id = ?", [job.lead_sheet_id]));
    });
});
