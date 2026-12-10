/**
 * Real-database checks for agency mode's candidate contact details (migration 122). Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB
 * 10.11 with every migration through 122. LinkedIn is a recording fake behind the real budget counter; nothing reaches Unipile.
 *
 *   - migration 122 re-runs,
 *   - set: validated and normalised, one primary, sources kept for known values, viewers refused, another workspace is the shared 404,
 *   - one source of truth: the primary email lands on leads.email of EVERY job the person is in (what campaign email steps read), the full list in
 *     contact_emails; clearing the emails clears the leads; the pool entry and every job show the same details,
 *   - emails that reached a lead another way show with their source (CSV import, a reply the bot confirmed),
 *   - Refresh profile: LinkedIn contact info fills EMPTY fields only (source linkedin, no extra call), never overwrites a typed value, and never
 *     after the details were removed; a lead that already has an email keeps it,
 *   - remove: only the owner or an admin, clears the person's details and every lead of theirs in the workspace (also outside their jobs), logs who
 *     and when (never the values), nothing else about the person changes,
 *   - the client's shortlist page never contains an email or a phone number, even when both are set.
 * Never point it at a real database: it deletes rows of the test workspaces.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const WS1 = "ws-contact-a", WS2 = "ws-contact-b";
const owner = { workspaceId: WS1, userId: "u-ct-owner", role: "owner" };
const member = { workspaceId: WS1, userId: "u-ct-member", role: "member" };
const colleague = { workspaceId: WS1, userId: "u-ct-colleague", role: "member" };
const viewer = { workspaceId: WS1, userId: "u-ct-viewer", role: "viewer" };
const other = { workspaceId: WS2, userId: "u-ct-other", role: "admin" };
const ACC = "00000000-0000-4a00-8000-00000000ac01";
const here = dirname(fileURLToPath(import.meta.url));

describe.skipIf(!URL_)("recruit contact details (real database)", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let jobs: typeof import("../services/recruit/jobs.service.js");
    let mode: typeof import("../services/recruit/agency-mode.js");
    let contacts: typeof import("../services/recruit/contacts.service.js");
    let lists: typeof import("../services/recruit/shortlists.service.js");
    let pool: typeof import("../services/recruit/pool.service.js");
    let gw: typeof import("../services/recruit/gateway.js");
    let profileAnswer: any = {};
    let profileCalls = 0;
    const OLD_FLAG = process.env.RECRUITER_SUITE;
    const person = (i: number) => ({ id: `ACoAAContact${i}`, name: `Contact Person ${i}`, headline: "Backend Engineer", location: "Berlin", profile_url: `https://www.linkedin.com/in/contact-${i}`, skills: ["Go"] });

    async function cleanup() {
        for (const t of ["recruit_contacts", "recruit_contact_log", "recruit_notes", "recruit_stage_log", "recruit_candidates", "recruit_jobs", "recruit_people", "recruit_shortlists", "recruit_shortlist_items", "recruit_share_links", "recruit_settings", "leads", "lead_sheets", "linkedin_accounts", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        }
        await execute("DELETE FROM workspaces WHERE id IN (?, ?)", [WS1, WS2]);
        await execute("DELETE FROM linkedin_api_usage WHERE account_id LIKE '%uni-ct-%'");
    }
    const expectCrm = async (p: Promise<unknown>, status: number) => {
        await assert.rejects(p, (e: any) => { assert.equal(e.status, status, e.message); return true; });
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.RECRUITER_SUITE = `${WS1},${WS2}`;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        jobs = await import("../services/recruit/jobs.service.js");
        mode = await import("../services/recruit/agency-mode.js");
        contacts = await import("../services/recruit/contacts.service.js");
        lists = await import("../services/recruit/shortlists.service.js");
        pool = await import("../services/recruit/pool.service.js");
        gw = await import("../services/recruit/gateway.js");
        await cleanup();
        await execute("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?, 'Contact Agency', 'u-ct-owner', NOW(3), NOW(3)), (?, 'Other', 'u-ct-other', NOW(3), NOW(3))", [WS1, WS2]);
        for (const [ws, u, r] of [[WS1, "u-ct-owner", "owner"], [WS1, "u-ct-member", "member"], [WS1, "u-ct-colleague", "member"], [WS1, "u-ct-viewer", "viewer"], [WS2, "u-ct-other", "admin"]]) {
            await execute("INSERT INTO workspace_members (workspace_id, user_id, role, source, created_at, updated_at) VALUES (?, ?, ?, 'test', NOW(3), NOW(3))", [ws, u, r]);
        }
        await execute("INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, linkedin_account_type, status, created_at, updated_at) VALUES (?, ?, 'uni-ct-1', 'p-ct', 'u-ct-member', 'Acc', 'classic', 'OK', NOW(3), NOW(3))", [ACC, WS1]);
        gw.setRecruitGateway({ profile: async (...args: any[]) => { await gw.spendRecruitCall(String(args[0])); profileCalls++; return profileAnswer; } } as any);
        await mode.setAgencyMode(owner as any, true);
        await mode.setAgencyMode(other as any, true);
    }, 120_000);
    afterAll(async () => {
        gw?.setRecruitGateway(null);
        if (OLD_FLAG === undefined) delete process.env.RECRUITER_SUITE; else process.env.RECRUITER_SUITE = OLD_FLAG;
        if (execute) await cleanup();
        await closePool?.();
    }, 120_000);

    it("migration 122 re-runs", async () => {
        const mysql = (await import("mysql2/promise")).default;
        const conn = await mysql.createConnection({ uri: URL_!, multipleStatements: true });
        const sql = readFileSync(resolve(here, "../../../../infra/database/122-recruit-contacts.sql"), "utf8");
        await conn.query(sql);
        await conn.query(sql);
        await conn.end();
    });

    let jobA = "", jobB = "", candA = "", candB = "", poolId = "";
    const leadOf = async (cand: string) => {
        const c = await queryOne("SELECT lead_id FROM recruit_candidates WHERE id = ?", [cand]);
        return queryOne("SELECT id, email, email_source, contact_emails, profile_id FROM leads WHERE id = ?", [c.lead_id]);
    };

    it("set: validated, normalised, one primary; copied to the lead of every job the person is in", async () => {
        jobA = (await jobs.createJob(member as any, { title: "Backend Engineer", linkedin_account_id: ACC })).id;
        jobB = (await jobs.createJob(member as any, { title: "Platform Engineer", linkedin_account_id: ACC })).id;
        await jobs.addCandidates(member as any, jobA, [person(1), person(2)], "search_classic");
        await jobs.addCandidates(member as any, jobB, [person(1)], "search_classic");
        candA = (await jobs.listCandidates(member as any, jobA, {})).items.find((c) => c.name === "Contact Person 1")!.id;
        candB = (await jobs.listCandidates(member as any, jobB, {})).items[0].id;
        poolId = (await pool.listPool(member as any, { q: "Contact Person 1" })).items[0].id;
        const p = await contacts.personOfCandidate(member as any, candA);
        assert.equal(p.lead_ids.length, 2);

        await expectCrm(contacts.setContacts(member as any, p, { emails: [{ value: "not an email" }] }), 400);
        await expectCrm(contacts.setContacts(member as any, p, { phones: [{ value: "call me" }] }), 400);
        await expectCrm(contacts.setContacts(viewer as any, p, { emails: [{ value: "a@b.co" }] }), 403);
        await expectCrm(contacts.personOfCandidate(other as any, candA), 404);

        const v = await contacts.setContacts(member as any, p, { emails: [{ value: "  Robin@Example.COM " }, { value: "robin.lee@work.example", primary: true }, { value: "robin@example.com" }], phones: [{ value: "+49  30 1234 5678" }] });
        assert.deepEqual(v.emails.map((e) => [e.value, e.primary, e.source, e.by]), [["robin@example.com", false, "manual", "u-ct-member"], ["robin.lee@work.example", true, "manual", "u-ct-member"]]);
        assert.deepEqual(v.phones.map((e) => [e.value, e.primary]), [["+49 30 1234 5678", true]]);
        for (const c of [candA, candB]) {
            const l = await leadOf(c);
            assert.equal(l.email, "robin.lee@work.example", "email steps read leads.email: every job's lead has the primary");
            assert.equal(l.email_source, "manual");
            assert.deepEqual(JSON.parse(l.contact_emails), ["robin@example.com", "robin.lee@work.example"]);
        }
        // the pool entry and the other job show the same details
        const fromPool = await contacts.getContacts(member as any, await contacts.personOfPoolEntry(member as any, poolId));
        assert.deepEqual(fromPool.emails.map((e) => e.value), v.emails.map((e) => e.value));
        assert.equal((await contacts.getContacts(member as any, await contacts.personOfCandidate(member as any, candB))).phones[0].value, "+49 30 1234 5678");
        // the other person of job A is untouched
        const other2 = (await jobs.listCandidates(member as any, jobA, {})).items.find((c) => c.name === "Contact Person 2")!;
        assert.equal((await leadOf(other2.id)).email, null);
        const logRow = await queryOne("SELECT action, actor_id, emails, phones, leads_changed FROM recruit_contact_log WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1", [WS1]);
        assert.deepEqual([logRow.action, logRow.actor_id, Number(logRow.emails), Number(logRow.phones), Number(logRow.leads_changed)], ["set", "u-ct-member", 2, 1, 2]);
    });

    it("emails that reached a lead another way show with their source; editing keeps a known source; clearing clears the leads", async () => {
        const p2c = (await jobs.listCandidates(member as any, jobA, {})).items.find((c) => c.name === "Contact Person 2")!;
        const l = await leadOf(p2c.id);
        await execute("UPDATE leads SET email = 'imported@example.com', email_source = NULL WHERE id = ?", [l.id]);
        const p2 = await contacts.personOfCandidate(member as any, p2c.id);
        let v = await contacts.getContacts(member as any, p2);
        assert.deepEqual(v.emails.map((e) => [e.value, e.source, e.primary]), [["imported@example.com", "csv", true]]);
        await execute("UPDATE leads SET email = 'reply@example.com', email_source = 'chat_confirmed' WHERE id = ?", [l.id]);
        v = await contacts.getContacts(member as any, p2);
        assert.deepEqual(v.emails.map((e) => [e.value, e.source]), [["reply@example.com", "reply"]]);
        v = await contacts.setContacts(member as any, p2, { emails: [{ value: "reply@example.com" }, { value: "typed@example.com", primary: true }] });
        assert.deepEqual(v.emails.map((e) => [e.value, e.source]), [["reply@example.com", "reply"], ["typed@example.com", "manual"]]);
        v = await contacts.setContacts(member as any, p2, { emails: [] });
        assert.equal(v.emails.length, 0);
        const after = await leadOf(p2c.id);
        assert.deepEqual([after.email, after.email_source, after.contact_emails], [null, null, null]);
    });

    it("Refresh profile fills EMPTY fields from LinkedIn (no extra call), never a typed value", async () => {
        // person 1 has typed details: LinkedIn changes nothing
        profileAnswer = { provider_id: "x", contact_info: { emails: ["linkedin@example.com"], phone_numbers: ["+44 20 7946 0000"] } };
        profileCalls = 0;
        await jobs.refreshCandidateProfile(member as any, candA);
        assert.equal(profileCalls, 1, "the one profile call of Refresh profile, nothing more");
        const p1 = await contacts.getContacts(member as any, await contacts.personOfCandidate(member as any, candA));
        assert.equal(p1.emails.find((e) => e.primary)!.value, "robin.lee@work.example");
        assert.ok(!p1.emails.some((e) => e.value === "linkedin@example.com"));
        assert.equal(p1.phones.length, 1);
        // a new person with nothing: filled, source linkedin; the job's lead gets the email
        await jobs.addCandidates(member as any, jobB, [person(3)], "search_classic");
        const c3 = (await jobs.listCandidates(member as any, jobB, {})).items.find((c) => c.name === "Contact Person 3")!;
        await jobs.refreshCandidateProfile(member as any, c3.id);
        const v3 = await contacts.getContacts(member as any, await contacts.personOfCandidate(member as any, c3.id));
        assert.deepEqual(v3.emails.map((e) => [e.value, e.source, e.primary]), [["linkedin@example.com", "linkedin", true]]);
        assert.deepEqual(v3.phones.map((e) => [e.value, e.source]), [["+44 20 7946 0000", "linkedin"]]);
        const l3 = await leadOf(c3.id);
        assert.deepEqual([l3.email, l3.email_source], ["linkedin@example.com", "linkedin"]);
        // a person with only a typed email: LinkedIn fills the empty phone and leaves the typed email alone
        const c2 = (await jobs.listCandidates(member as any, jobA, {})).items.find((c) => c.name === "Contact Person 2")!;
        const p2 = await contacts.personOfCandidate(member as any, c2.id);
        await contacts.setContacts(member as any, p2, { emails: [{ value: "typed2@example.com" }], phones: [] });
        await jobs.refreshCandidateProfile(member as any, c2.id);
        const v2 = await contacts.getContacts(member as any, p2);
        assert.deepEqual(v2.emails.map((e) => [e.value, e.source]), [["typed2@example.com", "manual"]]);
        assert.deepEqual(v2.phones.map((e) => [e.value, e.source]), [["+44 20 7946 0000", "linkedin"]]);
        assert.equal((await leadOf(c2.id)).email, "typed2@example.com");
        // in-house mode: Refresh profile writes no contact details
        await mode.setAgencyMode(owner as any, false);
        await jobs.addCandidates(member as any, jobB, [person(4)], "search_classic");
        await mode.setAgencyMode(owner as any, true);
        const c4 = (await jobs.listCandidates(member as any, jobB, {})).items.find((c) => c.name === "Contact Person 4")!;
        await mode.setAgencyMode(owner as any, false);
        await jobs.refreshCandidateProfile(member as any, c4.id);
        await mode.setAgencyMode(owner as any, true);
        assert.equal(await queryOne("SELECT 1 AS x FROM recruit_contacts WHERE workspace_id = ? AND profile_key = ?", [WS1, "acoaacontact4"]), null);
    });

    it("the client's shortlist page never contains an email or a phone number", async () => {
        const sl = await lists.createShortlist(member as any, jobA, { candidate_ids: (await jobs.listCandidates(member as any, jobA, {})).items.map((c) => c.id), fields: ["headline", "current_role", "location", "years", "note", "fit", "skills"] });
        for (const it of sl.items) await lists.updateItem(member as any, sl.id, it.id, { note: "Strong candidate." });
        const link = await lists.createShareLink(member as any, sl.id);
        for (const page of [await lists.openPublicShortlist(link.token), await lists.previewShortlist(member as any, sl.id)]) {
            const text = JSON.stringify(page);
            assert.ok(page && page.candidates.length === 2);
            for (const bad of ["@", "robin", "example.com", "work.example", "+49", "1234", "4930"]) assert.ok(!text.toLowerCase().includes(bad), `the client page must not contain ${bad}`);
        }
    });

    it("remove: owner or admin only; clears the person here and on every lead in the workspace; logs who and when", async () => {
        const p = await contacts.personOfCandidate(member as any, candA);
        // a lead of the same person outside their jobs (another list) also loses the email
        const sheet = "00000000-0000-4a00-8000-0000000ac0c1";
        await execute("INSERT INTO lead_sheets (id, name, workspace_id, type, source_type, created_at, updated_at) VALUES (?, 'Other list', ?, 'manual', 'manual', NOW(), NOW())", [sheet, WS1]);
        await execute("INSERT INTO leads (id, lead_sheet_id, workspace_id, profile_id, name, email, email_source, status, created_at, updated_at) VALUES (UUID(), ?, ?, 'ACoAAContact1', 'Contact Person 1', 'outside@example.com', 'linkedin', 'pending', NOW(), NOW())", [sheet, WS1]);
        await execute("INSERT INTO leads (id, lead_sheet_id, workspace_id, profile_id, name, email, status, created_at, updated_at) VALUES (UUID(), ?, ?, 'ACoAAContact1', 'Same id, other workspace', 'keep@example.com', 'pending', NOW(), NOW())", [sheet, WS2]);
        await expectCrm(contacts.removeContacts(colleague as any, p), 403);
        await expectCrm(contacts.removeContacts(viewer as any, p), 403);
        const before = await queryOne("SELECT name, headline FROM recruit_people WHERE workspace_id = ? AND profile_key = ?", [WS1, "acoaacontact1"]);
        const v = await contacts.removeContacts(member as any, p); // member added them, so member owns them
        assert.equal(v.emails.length + v.phones.length, 0);
        assert.ok(v.removed && v.removed.by === "u-ct-member");
        const leads = await query("SELECT workspace_id, email, contact_emails FROM leads WHERE profile_id = 'ACoAAContact1'");
        assert.deepEqual(leads.filter((l: any) => l.workspace_id === WS1).map((l: any) => [l.email, l.contact_emails]), [[null, null], [null, null], [null, null]]);
        assert.deepEqual(leads.filter((l: any) => l.workspace_id === WS2).map((l: any) => l.email), ["keep@example.com"]);
        const logRow = await queryOne("SELECT action, actor_id, leads_changed FROM recruit_contact_log WHERE workspace_id = ? AND action = 'removed' LIMIT 1", [WS1]);
        assert.deepEqual([logRow.action, logRow.actor_id, Number(logRow.leads_changed)], ["removed", "u-ct-member", 3]);
        assert.ok(!JSON.stringify(await query("SELECT * FROM recruit_contact_log WHERE workspace_id = ?", [WS1])).includes("@"), "the log never holds the values");
        assert.deepEqual(await queryOne("SELECT name, headline FROM recruit_people WHERE workspace_id = ? AND profile_key = ?", [WS1, "acoaacontact1"]), before);
        // LinkedIn does not fill them again after a removal; a person can still type new ones
        profileAnswer = { contact_info: { emails: ["again@example.com"] } };
        await jobs.refreshCandidateProfile(member as any, candA);
        assert.equal((await contacts.getContacts(member as any, p)).emails.length, 0);
        const typed = await contacts.setContacts(member as any, p, { emails: [{ value: "new@example.com" }] });
        assert.equal(typed.emails[0].value, "new@example.com");
        // an admin may remove anyone's
        await contacts.removeContacts(owner as any, p);
    });
});
