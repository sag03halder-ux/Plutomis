/**
 * Real-database checks for Recruit's agency mode (migration 121). Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the
 * schema and every migration through 121 applied. LinkedIn is never called (the gateway is a recording fake behind the real budget counter) and the AI is
 * a fake chat.
 *
 *   - migration 121 re-runs cleanly and seeds the submission note rate once,
 *   - agency mode OFF (the default): Recruit is exactly #233 (in-house stage keys, no client on jobs, no pool rows written, no ownership answer, agency
 *     stages and the client field refused); only owners/admins switch it; turning it on fills the pool from the jobs,
 *   - stages: the other mode's stages are read as the nearest own stage both ways, the client rejection takes a client reason,
 *   - clients: CRUD, fee rules, the similar-client warning names the colleague, owner change and delete only by the owner or an admin, another
 *     workspace's client is the shared 404, deleting a client keeps its jobs,
 *   - talent pool: saved once per person, the colleague warning, one-press add to another job (deduped), reassign rules,
 *   - shortlists and the share link: only the hash is stored, one active link per shortlist, wrong / malformed / expired / revoked tokens, agency mode
 *     or the suite off, another workspace's item, hidden fields never in the payload, hidden names, feedback writes only feedback, views counted,
 *     sharing moves candidates to Submitted,
 *   - placements: the fee from the client's terms (percent and fixed), an edited fee, the guarantee end, Placed, the revenue summary,
 *   - business development: hiring companies from Daily ICP leads (no LinkedIn call), the jobs search and the hiring managers search (one counted call
 *     each, in the daily leads body shape), save as list,
 *   - the AI submission note: a draft only, cleaned, refunded on failure.
 * Never point it at a real database: it deletes rows of the test workspaces.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const WS1 = "ws-agency-a", WS2 = "ws-agency-b";
const owner = { workspaceId: WS1, userId: "u-ag-owner", role: "owner" };
const member = { workspaceId: WS1, userId: "u-ag-member", role: "member" };
const colleague = { workspaceId: WS1, userId: "u-ag-colleague", role: "member" };
const viewer = { workspaceId: WS1, userId: "u-ag-viewer", role: "viewer" };
const other = { workspaceId: WS2, userId: "u-ag-other", role: "admin" };
const ACC = "00000000-0000-4a00-8000-00000000a001";
const here = dirname(fileURLToPath(import.meta.url));

describe.skipIf(!URL_)("recruit agency mode (real database)", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let jobs: typeof import("../services/recruit/jobs.service.js");
    let mode: typeof import("../services/recruit/agency-mode.js");
    let clients: typeof import("../services/recruit/clients.service.js");
    let pool: typeof import("../services/recruit/pool.service.js");
    let lists: typeof import("../services/recruit/shortlists.service.js");
    let place: typeof import("../services/recruit/placements.service.js");
    let bd: typeof import("../services/recruit/bd.service.js");
    let gw: typeof import("../services/recruit/gateway.js");
    let poolCore: typeof import("../services/recruit/pool-core.js");
    const calls: Array<{ fn: string; args: any[] }> = [];
    let searchAnswer: any = { items: [] };
    const OLD_FLAG = process.env.RECRUITER_SUITE;

    const person = (i: number, extra: Record<string, unknown> = {}) => ({
        id: `ACoAAAgency${i}`, name: `Agency Person ${i}`, headline: "Senior Backend Engineer at Shop", location: "Berlin, Germany", profile_url: `https://www.linkedin.com/in/agency-${i}`,
        skills: ["Go", "Kubernetes"], email: `p${i}@example.com`, work_experience: [{ position: "Backend Engineer", company: "Shop", start: "2016-01", current: true }], ...extra,
    });

    async function cleanup() {
        for (const t of ["recruit_notes", "recruit_stage_log", "recruit_candidates", "recruit_jobs", "recruit_clients", "recruit_people", "recruit_shortlists", "recruit_shortlist_items", "recruit_share_links", "recruit_placements", "recruit_settings", "leads", "lead_sheets", "linkedin_accounts", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        }
        await execute("DELETE FROM workspaces WHERE id IN (?, ?)", [WS1, WS2]);
        await execute("DELETE FROM linkedin_api_usage WHERE account_id LIKE 'uni-ag-%' OR account_id LIKE 'rc:uni-ag-%'");
    }
    const expectCrm = async (p: Promise<unknown>, status: number, code?: string) => {
        await assert.rejects(p, (e: any) => {
            assert.equal(e.status, status, `${e.message}`);
            if (code) assert.equal(e.code, code);
            return true;
        });
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.RECRUITER_SUITE = `${WS1},${WS2}`;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        jobs = await import("../services/recruit/jobs.service.js");
        mode = await import("../services/recruit/agency-mode.js");
        clients = await import("../services/recruit/clients.service.js");
        pool = await import("../services/recruit/pool.service.js");
        lists = await import("../services/recruit/shortlists.service.js");
        place = await import("../services/recruit/placements.service.js");
        bd = await import("../services/recruit/bd.service.js");
        gw = await import("../services/recruit/gateway.js");
        poolCore = await import("../services/recruit/pool-core.js");
        await cleanup();
        await execute("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?, 'Northstar Talent', 'u-ag-owner', NOW(3), NOW(3)), (?, 'Other Agency', 'u-ag-other', NOW(3), NOW(3))", [WS1, WS2]);
        for (const [ws, u, r] of [[WS1, "u-ag-owner", "owner"], [WS1, "u-ag-member", "member"], [WS1, "u-ag-colleague", "member"], [WS1, "u-ag-viewer", "viewer"], [WS2, "u-ag-other", "admin"]]) {
            await execute("INSERT INTO workspace_members (workspace_id, user_id, role, source, created_at, updated_at) VALUES (?, ?, ?, 'test', NOW(3), NOW(3))", [ws, u, r]);
        }
        await execute("INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, linkedin_account_type, status, created_at, updated_at) VALUES (?, ?, 'uni-ag-classic', 'p-ag', 'u-ag-member', 'Acc', 'classic', 'OK', NOW(3), NOW(3))", [ACC, WS1]);
        gw.setRecruitGateway({
            search: async (...args: any[]) => { await gw.spendRecruitCall(String(args[0])); calls.push({ fn: "search", args }); return searchAnswer; },
        } as any);
    }, 120_000);
    afterAll(async () => {
        gw?.setRecruitGateway(null);
        if (OLD_FLAG === undefined) delete process.env.RECRUITER_SUITE; else process.env.RECRUITER_SUITE = OLD_FLAG;
        if (execute) await cleanup();
        await closePool?.();
    }, 120_000);
    beforeEach(() => { calls.length = 0; });

    it("migration 121 re-runs and seeds the submission note rate once", async () => {
        const mysql = (await import("mysql2/promise")).default;
        const conn = await mysql.createConnection({ uri: URL_!, multipleStatements: true });
        const sql = readFileSync(resolve(here, "../../../../infra/database/121-recruit-agency.sql"), "utf8");
        await conn.query(sql);
        await conn.query(sql);
        await conn.end();
        const rate = await query("SELECT credits FROM ai_credit_rates WHERE action_key = 'recruit.submission_note'");
        assert.deepEqual(rate.map((r: any) => Number(r.credits)), [1]);
        const col = await queryOne("SELECT CHARACTER_MAXIMUM_LENGTH AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'recruit_candidates' AND column_name = 'stage'");
        assert.equal(Number(col.n), 20);
    });

    let jobA = "", jobB = "";
    it("agency mode off (the default): Recruit is exactly as before, and agency things are refused", async () => {
        assert.equal(await mode.agencyModeOn(WS1), false);
        jobA = (await jobs.createJob(member as any, { title: "Backend Engineer", must_haves: ["Go", "Kubernetes"], linkedin_account_id: ACC })).id;
        const job = await jobs.getJob(member as any, jobA);
        assert.equal("client" in job, false);
        assert.deepEqual(Object.keys(job.counts), ["sourced", "contacted", "replied", "screening", "interview", "offer", "hired", "rejected"]);
        const added: any = await jobs.addCandidates(member as any, jobA, [person(1), person(2)], "search_classic");
        assert.deepEqual(Object.keys(added).sort(), ["added", "already_in_job", "invalid", "total"]);
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM recruit_people WHERE workspace_id = ?", [WS1])).n), 0);
        const list = await jobs.listCandidates(member as any, jobA, {});
        assert.deepEqual(Object.keys(list.counts), ["sourced", "contacted", "replied", "screening", "interview", "offer", "hired", "rejected"]);
        await expectCrm(jobs.patchCandidate(member as any, list.items[0].id, { stage: "placed" as any }), 400);
        await expectCrm(jobs.updateJob(member as any, jobA, { client_id: "x" }), 400);
        await expectCrm(clients.listClients(member as any), 409, "agency_mode_off");
        // an in-house move to Interview, which agency mode will read as Client interview
        await jobs.patchCandidate(member as any, list.items[0].id, { stage: "interview" });
    });

    it("settings: only owners and admins switch agency mode; on fills the pool once per person, owned by whoever added them", async () => {
        await expectCrm(mode.setAgencyMode(member as any, true), 403);
        await expectCrm(mode.setAgencyMode(viewer as any, true), 403);
        const s = await mode.setAgencyMode(owner as any, true, { syncPool: poolCore.syncPoolFromCandidates });
        assert.equal(s.agency_mode, true);
        assert.equal(s.pool_added, 2);
        const again = await mode.setAgencyMode(owner as any, true, { syncPool: poolCore.syncPoolFromCandidates });
        assert.equal(again.pool_added, 0);
        const rows = await query("SELECT owner_id FROM recruit_people WHERE workspace_id = ?", [WS1]);
        assert.deepEqual(rows.map((r: any) => r.owner_id), ["u-ag-member", "u-ag-member"]);
        assert.equal(await mode.agencyModeOn(WS2), false);
        await expectCrm(clients.listClients(other as any), 409, "agency_mode_off");
        await mode.setAgencyMode(other as any, true);
        // the suite flag wins: off for the workspace means not an agency, whatever is stored
        process.env.RECRUITER_SUITE = WS2;
        assert.equal(await mode.agencyModeOn(WS1), false);
        process.env.RECRUITER_SUITE = `${WS1},${WS2}`;
    });

    it("stages: agency reads interview as Client interview, uses its own set, client reasons; switching back reads Placed as Hired", async () => {
        const list = await jobs.listCandidates(member as any, jobA, {});
        assert.deepEqual(Object.keys(list.counts), ["sourced", "contacted", "replied", "screening", "submitted", "client_interview", "offer", "placed", "rejected", "client_rejected"]);
        assert.equal(list.counts.client_interview as any, 1);
        const second = list.items.find((c) => c.stage === "sourced")!;
        await expectCrm(jobs.patchCandidate(member as any, second.id, { stage: "hired" as any }), 400);
        await expectCrm(jobs.patchCandidate(member as any, second.id, { stage: "client_rejected" as any, rejection_reason: "no_reply" }), 400);
        const rej = await jobs.patchCandidate(member as any, second.id, { stage: "client_rejected" as any, rejection_reason: "culture" });
        assert.equal(rej.stage, "client_rejected");
        assert.equal(rej.rejection_reason, "culture");
        await mode.setAgencyMode(owner as any, false);
        const inHouse = await jobs.listCandidates(member as any, jobA, {});
        assert.equal(inHouse.counts.rejected, 1);
        assert.equal(inHouse.items.find((c) => c.id === second.id)!.rejection_reason, null);
        await mode.setAgencyMode(owner as any, true);
        await jobs.patchCandidate(member as any, second.id, { stage: "screening" as any });
    });

    let clientId = "";
    it("clients: create with fee rules, similar-client warning naming the colleague, owner change and delete rules, other workspace", async () => {
        await expectCrm(clients.createClient(member as any, { name: "Acme", fee_type: "percent" }), 400);
        await expectCrm(clients.createClient(viewer as any, { name: "Acme" }), 403);
        const a = await clients.createClient(member as any, { name: "Acme GmbH", website: "https://www.acme.com/jobs", fee_type: "percent", fee_percent: 20, fee_currency: "eur", guarantee_days: 90, contacts: [{ name: "Robin Lee", email: "ROBIN@acme.com" }, { name: "" }] });
        clientId = a.client.id;
        assert.equal(a.client.domain, "acme.com");
        assert.equal(a.client.owner_id, "u-ag-member");
        assert.deepEqual(a.client.contacts, [{ name: "Robin Lee", title: null, email: "robin@acme.com", phone: null }]);
        assert.deepEqual(a.client.fee, { type: "percent", percent: 20, fixed: null, currency: "EUR" });
        const dup = await clients.createClient(colleague as any, { name: "ACME Inc.", website: "acme.com" });
        assert.equal(dup.similar.length, 1);
        assert.equal(dup.similar[0].owner_id, "u-ag-member");
        await expectCrm(clients.updateClient(colleague as any, clientId, { owner_id: "u-ag-colleague" }), 403);
        await expectCrm(clients.updateClient(member as any, clientId, { owner_id: "u-not-member" }), 404);
        await expectCrm(clients.getClient(other as any, clientId), 404);
        await expectCrm(clients.deleteClient(colleague as any, clientId), 403);
        await clients.deleteClient(owner as any, dup.client.id);
        const switched = await clients.updateClient(member as any, clientId, { fee_type: "fixed", fee_fixed: 15000 });
        assert.deepEqual(switched.client.fee, { type: "fixed", percent: null, fixed: 15000, currency: "EUR" });
        await clients.updateClient(member as any, clientId, { fee_type: "percent", fee_percent: 20 });
    });

    it("jobs under a client: set, filter, foreign client refused, delete client keeps the job", async () => {
        const otherClient = (await clients.createClient(other as any, { name: "Elsewhere" })).client.id;
        await expectCrm(jobs.updateJob(member as any, jobA, { client_id: otherClient }), 404);
        const j = await jobs.updateJob(member as any, jobA, { client_id: clientId });
        assert.deepEqual(j.client, { id: clientId, name: "Acme GmbH" });
        jobB = (await jobs.createJob(member as any, { title: "Platform Engineer", must_haves: ["Go"], linkedin_account_id: ACC })).id;
        assert.deepEqual((await jobs.listJobs(member as any, { client_id: clientId })).map((x) => x.id), [jobA]);
        const c = await clients.getClient(member as any, clientId);
        assert.deepEqual(c.jobs, { total: 1, open: 0 });
        const temp = (await clients.createClient(owner as any, { name: "Temp Co" })).client.id;
        await jobs.updateJob(member as any, jobB, { client_id: temp });
        assert.equal((await clients.deleteClient(owner as any, temp)).jobs_unlinked, 1);
        assert.equal((await jobs.getJob(member as any, jobB)).client, null);
    });

    it("talent pool: each person once, the colleague warning, one press into another job, reassign rules", async () => {
        searchAnswer = { items: [person(1), person(3)] };
        const found: any = await jobs.searchCandidates(colleague as any, jobB, { criteria: { titles: ["Engineer"] } });
        const p1 = found.items.find((x: any) => x.profile_id === "ACoAAAgency1");
        assert.equal(p1.pool.owner_id, "u-ag-member");
        assert.equal(found.items.find((x: any) => x.profile_id === "ACoAAAgency3").pool, null);
        const added: any = await jobs.addCandidates(colleague as any, jobB, [person(1), person(3)], "search_classic");
        assert.equal(added.added, 2);
        assert.deepEqual(added.owned_by_others.map((o: any) => [o.name, o.owner_id]), [["Agency Person 1", "u-ag-member"]]);
        const all = await pool.listPool(member as any, {});
        assert.equal(all.total, 3);
        const p1row = all.items.find((x) => x.name === "Agency Person 1")!;
        assert.equal(p1row.owner_id, "u-ag-member");
        assert.equal(p1row.jobs.length, 2);
        assert.equal(p1row.last_touched_by, "u-ag-colleague");
        assert.equal((await pool.listPool(member as any, { q: "kubernetes" })).total, 3);
        assert.equal((await pool.listPool(member as any, { owner_id: "u-ag-colleague" })).total, 1);
        // one press: Person 3 into job A (Person 1 is already there and is skipped)
        const p3 = all.items.find((x) => x.name === "Agency Person 3")!;
        const r = await pool.addPoolPeopleToJob(member as any, jobA, [p3.id, p1row.id, "nope"]);
        assert.equal(r.added, 1);
        assert.equal(r.already_in_job, 1);
        assert.equal(r.not_found, 1);
        const inA = (await jobs.listCandidates(member as any, jobA, {})).items.find((c) => c.name === "Agency Person 3")!;
        assert.equal(inA.source, "talent_pool");
        assert.ok(inA.fit && inA.fit.years !== null && inA.fit.years >= 9, "positions survive the round trip, so years are known");
        await expectCrm(pool.reassignPoolPerson(member as any, p3.id, "u-ag-member"), 403);
        assert.equal((await pool.reassignPoolPerson(owner as any, p3.id, "u-ag-member")).owner_id, "u-ag-member");
        await expectCrm(pool.getPoolPerson(other as any, p3.id), 404);
    });

    let listId = "", token = "";
    it("shortlist: same job only, the link stores only a hash, one active link, moves candidates to Submitted", async () => {
        const cands = (await jobs.listCandidates(member as any, jobA, {})).items;
        const fromB = (await jobs.listCandidates(member as any, jobB, {})).items[0];
        const notes = cands[0];
        await jobs.addNote(member as any, notes.id, "Private: wants 120k, call after 6pm");
        await jobs.patchCandidate(member as any, notes.id, { tags: ["secret-tag"] });
        const sl = await lists.createShortlist(member as any, jobA, { candidate_ids: [...cands.map((c) => c.id), fromB.id], hide_names: false });
        listId = sl.id;
        assert.equal(sl.items.length, cands.length);
        assert.equal(sl.client_id, clientId);
        await expectCrm(lists.createShareLink(viewer as any, listId), 403);
        await expectCrm(lists.getShortlist(other as any, listId), 404);
        const first = await lists.createShareLink(member as any, listId, {});
        const second = await lists.createShareLink(member as any, listId, { expires_in_days: 3 });
        token = second.token;
        assert.match(token, /^[A-Za-z0-9_-]{43}$/);
        assert.equal(second.path, `/shortlist/${token}`);
        const stored = await query("SELECT token_hash, revoked_at, DATEDIFF(expires_at, NOW()) AS d FROM recruit_share_links WHERE shortlist_id = ? ORDER BY created_at ASC", [listId]);
        assert.equal(stored.length, 2);
        assert.ok(stored[0].revoked_at, "the first link was revoked by the second");
        assert.equal(stored[1].token_hash, lists.hashToken(token));
        assert.ok(!JSON.stringify(stored).includes(token) && !JSON.stringify(stored).includes(first.token));
        assert.ok(Number(stored[1].d) >= 2 && Number(stored[1].d) <= 3);
        assert.equal(await lists.openPublicShortlist(first.token), null);
        const moved = (await jobs.listCandidates(member as any, jobA, {})).items;
        assert.ok(moved.filter((c) => c.stage === "submitted").length >= 2);
        assert.equal(moved.find((c) => c.id === notes.id)!.stage, "client_interview", "a candidate further along is not moved back");
    });

    it("public page: only the chosen fields, never contact details, notes, tags, owner or ids; names hidden until revealed; views counted", async () => {
        const page = (await lists.openPublicShortlist(token))!;
        assert.equal(page.agency, "Northstar Talent");
        assert.equal(page.client, "Acme GmbH");
        const text = JSON.stringify(page);
        for (const bad of ["@example.com", "linkedin.com", "secret-tag", "Private:", "u-ag-", "ACoAA", "lead_id", "profile_url", "owner", WS1, "picture"]) assert.ok(!text.includes(bad), `the page must not contain ${bad}`);
        const c = page.candidates[0];
        assert.ok(c.name && c.headline && c.current_role && c.location !== undefined && "years" in c && "fit" in c && "note" in c);
        assert.equal("skills" in c, false);
        await lists.updateShortlist(member as any, listId, { hide_names: true, fields: ["headline", "skills"] });
        const hidden = (await lists.openPublicShortlist(token))!;
        assert.deepEqual(hidden.candidates.map((x) => x.name), hidden.candidates.map(() => null));
        assert.equal(hidden.candidates[0].label, "Candidate 1");
        assert.deepEqual(Object.keys(hidden.candidates[0]).sort(), ["feedback", "feedback_comment", "headline", "item_id", "label", "name", "name_hidden", "name_requested", "skills"].sort());
        assert.ok(!JSON.stringify(hidden).includes("Agency Person"));
        const views = await queryOne("SELECT view_count, last_viewed_at FROM recruit_share_links WHERE token_hash = ?", [lists.hashToken(token)]);
        assert.equal(Number(views.view_count), 2);
        assert.ok(views.last_viewed_at);
        // the recruiter's preview is the same page and is not counted
        await lists.previewShortlist(member as any, listId);
        assert.equal(Number((await queryOne("SELECT view_count FROM recruit_share_links WHERE token_hash = ?", [lists.hashToken(token)])).view_count), 2);
    });

    it("feedback: only on this shortlist's items, only the feedback columns, name requests, then a reveal", async () => {
        const page = (await lists.openPublicShortlist(token))!;
        const itemId = page.candidates[0].item_id;
        const before = await queryOne("SELECT note, fields_json, candidate_id, position FROM recruit_shortlist_items WHERE id = ?", [itemId]);
        const out: any = await lists.submitPublicFeedback(token, { item_id: itemId, verdict: "interested", comment: "Can they start in March?", ask_name: true });
        assert.equal(out.feedback, "interested");
        assert.equal(out.name_requested, true);
        const after = await queryOne("SELECT note, fields_json, candidate_id, position, feedback, feedback_comment FROM recruit_shortlist_items WHERE id = ?", [itemId]);
        assert.deepEqual([after.note, after.fields_json, after.candidate_id, after.position], [before.note, before.fields_json, before.candidate_id, before.position]);
        assert.equal(after.feedback_comment, "Can they start in March?");
        // an item of another shortlist (another workspace) cannot be written through this token
        const otherJob = (await jobs.createJob(other as any, { title: "Other" })).id;
        await jobs.addCandidates(other as any, otherJob, [person(9)], "search_classic");
        const otherList = await lists.createShortlist(other as any, otherJob, { candidate_ids: (await jobs.listCandidates(other as any, otherJob, {})).items.map((c) => c.id) });
        const foreignItem = otherList.items[0].id;
        assert.equal(await lists.submitPublicFeedback(token, { item_id: foreignItem, verdict: "not_interested" }), "no_item");
        assert.equal((await queryOne("SELECT feedback FROM recruit_shortlist_items WHERE id = ?", [foreignItem])).feedback, null);
        const otherLink = await lists.createShareLink(other as any, otherList.id);
        assert.equal(await lists.submitPublicFeedback(otherLink.token, { item_id: itemId, verdict: "not_interested" }), "no_item");
        assert.equal((await lists.openPublicShortlist(otherLink.token))!.candidates.length, 1);
        // the recruiter sees the request and reveals the name
        const sl = await lists.getShortlist(member as any, listId);
        const it0 = sl.items.find((i) => i.id === itemId)!;
        assert.ok(it0.name_requested_at);
        assert.equal(it0.feedback, "interested");
        await lists.updateItem(member as any, listId, itemId, { name_revealed: true });
        assert.ok((await lists.openPublicShortlist(token))!.candidates.find((c) => c.item_id === itemId)!.name);
    });

    it("inactive links: wrong, malformed, expired, revoked, agency mode off, suite off, deleted shortlist", async () => {
        assert.equal(await lists.openPublicShortlist(lists.newToken()), null);
        assert.equal(await lists.openPublicShortlist("short"), null);
        assert.equal(await lists.openPublicShortlist(`${token.slice(0, 42)}!`), null);
        await mode.setAgencyMode(owner as any, false);
        assert.equal(await lists.openPublicShortlist(token), null);
        await mode.setAgencyMode(owner as any, true);
        process.env.RECRUITER_SUITE = WS2;
        assert.equal(await lists.openPublicShortlist(token), null);
        process.env.RECRUITER_SUITE = `${WS1},${WS2}`;
        assert.ok(await lists.openPublicShortlist(token));
        await execute("UPDATE recruit_share_links SET expires_at = NOW(3) - INTERVAL 1 SECOND WHERE token_hash = ?", [lists.hashToken(token)]);
        assert.equal(await lists.openPublicShortlist(token), null);
        assert.equal(await lists.submitPublicFeedback(token, { item_id: "x", verdict: "interested" }), null);
        const link = await queryOne("SELECT id FROM recruit_share_links WHERE token_hash = ?", [lists.hashToken(token)]);
        await expectCrm(lists.updateShareLink(other as any, link.id, { expires_in_days: 5 }), 404);
        assert.equal((await lists.updateShareLink(member as any, link.id, { expires_in_days: 5 })).status, "active");
        assert.ok(await lists.openPublicShortlist(token));
        await expectCrm(lists.revokeShareLink(other as any, link.id), 404);
        assert.equal((await lists.revokeShareLink(member as any, link.id)).status, "revoked");
        assert.equal(await lists.openPublicShortlist(token), null);
        const fresh = await lists.createShareLink(member as any, listId);
        assert.ok(await lists.openPublicShortlist(fresh.token));
        token = fresh.token;
    });

    it("AI submission note: a cleaned draft, nothing saved, refunded on failure, viewer refused", async () => {
        const sl = await lists.getShortlist(member as any, listId);
        const item = sl.items[0];
        let asked = 0;
        const chat = async () => { asked++; return { choices: [{ message: { content: '{"note":"Robin runs Go services at Shop — they also know Kubernetes."}' } }] }; };
        const r = await lists.draftSubmissionNote(member as any, listId, item.id, { chat });
        assert.equal(r.draft, "Robin runs Go services at Shop, they also know Kubernetes.");
        assert.equal((await lists.getShortlist(member as any, listId)).items[0].note, item.note);
        await expectCrm(lists.draftSubmissionNote(member as any, listId, item.id, { chat: async () => { throw new Error("boom"); } }), 503);
        await expectCrm(lists.draftSubmissionNote(viewer as any, listId, item.id, { chat }), 403);
        await expectCrm(lists.draftSubmissionNote(other as any, listId, item.id, { chat }), 404);
        assert.equal(asked, 1);
        const saved = await lists.updateItem(member as any, listId, item.id, { note: r.draft });
        assert.equal(saved.items.find((i) => i.id === item.id)!.note, r.draft);
    });

    it("placements: fee from the terms, an edited fee, the guarantee end, Placed, the revenue summary", async () => {
        const c = (await jobs.listCandidates(member as any, jobA, {})).items[0];
        await expectCrm(place.savePlacement(member as any, c.id, { salary: 100000 }), 400);
        const p = (await place.savePlacement(member as any, c.id, { start_date: "2026-03-02", salary: 100000, currency: "eur" }))!;
        assert.equal(p.fee_amount, 20000);
        assert.equal(p.fee_edited, false);
        assert.equal(p.guarantee_end, "2026-05-31");
        assert.equal(p.client_name, "Acme GmbH");
        assert.equal((await jobs.getCandidate(member as any, c.id)).stage, "placed");
        const edited = (await place.savePlacement(member as any, c.id, { fee_amount: 18000 }))!;
        assert.equal(edited.fee_amount, 18000);
        assert.equal(edited.fee_edited, true);
        assert.equal(edited.fee_from_terms, 20000);
        const back = (await place.savePlacement(member as any, c.id, { fee_amount: null, salary: 110000 }))!;
        assert.equal(back.fee_amount, 22000);
        await expectCrm(place.savePlacement(member as any, c.id, { guarantee_end: "2026-01-01" }), 400);
        await place.patchPlacement(member as any, p.id, { invoice_status: "paid" });
        const c2 = (await jobs.listCandidates(colleague as any, jobB, {})).items[0];
        await place.savePlacement(colleague as any, c2.id, { start_date: "2026-04-10", salary: 90000, currency: "EUR", fee_amount: 9000 });
        const s = await place.placementSummary(member as any, {});
        assert.deepEqual(s.totals, { placements: 2, fees: { EUR: 31000 }, paid: { EUR: 22000 }, unpaid: { EUR: 9000 } });
        assert.deepEqual(s.by_month.map((m) => [m.month, m.placements]), [["2026-03", 1], ["2026-04", 1]]);
        assert.deepEqual(s.by_recruiter.map((r) => r.recruiter_id), ["u-ag-member", "u-ag-colleague"]);
        assert.deepEqual(s.by_client.map((x) => x.name), ["Acme GmbH", "No client"]);
        assert.equal((await place.listPlacements(member as any, { from: "2026-04-01" })).length, 1);
        await expectCrm(place.savePlacement(other as any, c.id, { start_date: "2026-01-01" }), 404);
        assert.equal((await place.candidateAgencyInfo(member as any, c.id)).placement!.id, p.id);
    });

    it("business development: Daily ICP leads read without LinkedIn; jobs and hiring manager searches are one counted call each; save as list", async () => {
        const sheet = "00000000-0000-4a00-8000-0000000ab001";
        await execute("INSERT INTO lead_sheets (id, name, workspace_id, type, source_type, created_at, updated_at) VALUES (?, 'Daily ICP', ?, 'icp_daily', 'icp_daily', NOW(), NOW())", [sheet, WS1]);
        const lead = (n: number, company: string, cid: string, role: string) =>
            execute("INSERT INTO leads (id, lead_sheet_id, workspace_id, profile_id, name, headline, current_company, company_id, company_website, signal_job_title, signal_job_url, daily_batch_date, status, created_at, updated_at) VALUES (UUID(), ?, ?, ?, ?, 'VP Engineering', ?, ?, ?, ?, 'https://www.linkedin.com/jobs/view/1', CURDATE(), 'pending', NOW(), NOW())",
                [sheet, WS1, `dl-${n}`, `Lead ${n}`, company, cid, company === "Acme GmbH" ? "acme.com" : null, role]);
        await lead(1, "Acme GmbH", "111", "Staff Engineer");
        await lead(2, "Acme GmbH", "111", "SRE");
        await lead(3, "Globex", "222", "Data Engineer");
        const r = await bd.hiringFromDailyLeads(member as any, {});
        assert.equal(calls.length, 0);
        const acme = r.companies.find((c) => c.name === "Acme GmbH")!;
        assert.deepEqual(acme.roles.map((x) => x.title).sort(), ["SRE", "Staff Engineer"]);
        assert.equal(acme.people.length, 2);
        assert.equal(acme.client!.id, clientId);
        assert.equal(r.companies.find((c) => c.name === "Globex")!.client, null);
        assert.equal((await bd.hiringFromDailyLeads(member as any, { q: "data" })).companies.length, 1);

        searchAnswer = { items: [{ id: "9001", title: "Go Engineer", company: { id: "333", name: "Initech" }, posted_at: "2026-11-01T00:00:00Z", location: "Berlin" }, { id: "9002", title: "SRE", company: { id: "333", name: "Initech" } }, { title: "" }], cursor: "c2" };
        const s = await bd.searchHiringCompanies(member as any, { keywords: "go engineer", account_id: ACC, posted_within_days: 7 });
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].args[1], { api: "classic", category: "jobs", keywords: "go engineer", sort_by: "date", date_posted: 7 });
        assert.equal(s.companies.length, 1);
        assert.equal(s.companies[0].roles.length, 2);
        assert.equal(s.companies[0].roles[0].url, "https://www.linkedin.com/jobs/view/9001");
        const used = await queryOne("SELECT calls FROM linkedin_api_usage WHERE account_id = 'rc:uni-ag-classic' AND usage_date = UTC_DATE()");
        assert.ok(Number(used.calls) >= 1);
        searchAnswer = { items: [{ id: "ACoAAMgr1", name: "Morgan Hale", headline: "Head of Engineering" }] };
        const m = await bd.findHiringManagers(member as any, { company_id: "333", account_id: ACC });
        assert.deepEqual(calls[1].args[1], { api: "classic", category: "people", keywords: bd.DEFAULT_MANAGER_KEYWORDS, company: ["333"] });
        assert.equal(m.people[0].name, "Morgan Hale");
        await expectCrm(bd.findHiringManagers(member as any, { company_id: "abc", account_id: ACC }), 400);
        await expectCrm(bd.searchHiringCompanies(other as any, { keywords: "x", account_id: ACC }), 404);
        const saved = await bd.saveOutreachList(member as any, { name: "Initech managers", people: m.people });
        assert.equal(saved.added, 1);
        const sheetRow = await queryOne("SELECT source_type FROM lead_sheets WHERE id = ? AND workspace_id = ?", [saved.lead_sheet_id, WS1]);
        assert.equal(sheetRow.source_type, "recruit_bd");
    });

    it("deleting a job drops its shortlists and links; placements stay for the revenue view", async () => {
        await jobs.deleteJob(member as any, jobA);
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM recruit_shortlists WHERE workspace_id = ? AND job_id = ?", [WS1, jobA])).n), 0);
        assert.equal(Number((await queryOne("SELECT COUNT(*) AS n FROM recruit_share_links WHERE workspace_id = ? AND shortlist_id = ?", [WS1, listId])).n), 0);
        assert.equal(await lists.openPublicShortlist(token), null);
        assert.equal((await place.listPlacements(member as any, {})).length, 2);
    });
});
