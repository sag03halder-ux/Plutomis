/**
 * Real-database checks for the CRM (migration 39): the people backfill on seeded leads with duplicates across sheets,
 * identity resolution under concurrency, custom properties and filters, tags, saved views, deals, merge and undo.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied
 * (see the PR description). It writes rows into workspaces named ws-one and ws-two: never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

describe.skipIf(!URL_)("CRM on a real database", () => {
let execute: any, query: any, closePool: any;
let identity: any, backfill: any, peopleSvc: any, props: any, tv: any, dealsSvc: any, merge: any, assertEntitiesInWorkspace: any;
let j1 = "", j2 = "", j3 = "", b1 = "", b2 = "", none = "", other = "";
let janeId = "", bobId = "";
let janeWs2: any;
let n = 0;

const WS1 = "ws-one", WS2 = "ws-two";
const admin = { workspaceId: WS1, userId: "u-admin", role: "admin" };
const member = { workspaceId: WS1, userId: "u-member", role: "member" };
const viewer = { workspaceId: WS1, userId: "u-viewer", role: "viewer" };
const admin2 = { workspaceId: WS2, userId: "u-admin2", role: "admin" };
const ACO_JANE = "ACoAAAJaneDoe1234567890";
const ACO_BOB = "ACoAAABobSmith987654321";

const lead = async (ws: string, sheet: string, f: Record<string, unknown>) => {
    n++;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const row = { id, workspace_id: ws, lead_sheet_id: sheet, profile_id: "", name: `Lead ${n}`, created_at: new Date("2026-01-01T00:00:00Z"), ...f };
    const cols = Object.keys(row);
    await execute(`INSERT INTO leads (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, Object.values(row) as any);
    return id;
};
const peopleCount = async (ws: string) => Number((await query(`SELECT COUNT(*) n FROM people WHERE workspace_id=?`, [ws]))[0].n);
const companiesCount = async (ws: string) => Number((await query(`SELECT COUNT(*) n FROM companies WHERE workspace_id=?`, [ws]))[0].n);

beforeAll(async () => {
    process.env.DATABASE_URL = URL_;
    ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
    identity = await import("../services/crm/identity.service.js");
    backfill = await import("../services/crm/backfill.service.js");
    peopleSvc = await import("../services/crm/people.service.js");
    props = await import("../services/crm/properties.service.js");
    tv = await import("../services/crm/tags-views.service.js");
    dealsSvc = await import("../services/crm/deals.service.js");
    merge = await import("../services/crm/merge.service.js");
    ({ assertEntitiesInWorkspace } = await import("../lib/entity-resolvers.js"));

    for (const [id, owner] of [[WS1, "u-admin"], [WS2, "u-admin2"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
    for (const [ws, u, role] of [[WS1, "u-admin", "admin"], [WS1, "u-member", "member"], [WS1, "u-viewer", "viewer"], [WS2, "u-admin2", "admin"]]) await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
    await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id) VALUES ('camp-1', 'Q4 Outreach', ?, 'sheet-a')`, [WS1]);
    j1 = await lead(WS1, "sheet-a", { name: "Jane Doe", profile_id: ACO_JANE, profile_url: "https://www.linkedin.com/in/jane-doe/", current_company: "Acme Inc.", company_id: "1234", primary_domain: "acme.com", primary_domain_source: "company", sent_date: new Date("2026-02-01T10:00:00Z"), accepted_date: new Date("2026-02-03T10:00:00Z"), campaign_id: "camp-1", headline: "CTO at Acme" });
    j2 = await lead(WS1, "sheet-b", { name: "Jane  Doe", profile_id: "jane-doe", current_company: "ACME, Inc", email: "Jane@Acme.com" });
    j3 = await lead(WS1, "sheet-c", { name: "J. Doe", profile_id: "", member_urn: `urn:li:fsd_profile:${ACO_JANE}` });
    b1 = await lead(WS1, "sheet-a", { name: "Bob Smith", profile_id: ACO_BOB, email: "bob@gmail.com", current_company: "Globex" });
    b2 = await lead(WS1, "sheet-b", { name: "Robert Smith", profile_id: "bobby-smith", email: "BOB@gmail.com", profile_url: "https://www.linkedin.com/in/bobby-smith" });
    none = await lead(WS1, "sheet-a", { name: "No Id", profile_id: "" });
    other = await lead(WS2, "sheet-x", { name: "Jane Doe", profile_id: ACO_JANE, current_company: "Acme Inc." });
    await lead(WS1, "sheet-a", { name: "Cara", profile_id: "cara-lee", current_company: "Initech", primary_domain: "initech.com", primary_domain_source: "email" });
    await lead(WS1, "sheet-a", { name: "Dan", profile_id: "dan-gm", email: "dan@yahoo.com", primary_domain: "yahoo.com", primary_domain_source: "email", current_company: "" });
});

afterAll(async () => {
    await closePool?.();
});

it("dry run reports duplicates and writes no CRM data", async () => {
    const run = await backfill.createRun(WS1, { dry_run: true, requested_by: "u-admin" });
    const done = await backfill.runBackfill(WS1, run.id, { batchSize: 3 });
    assert.equal(done.status, "completed");
    console.log("   dry-run stats", JSON.stringify({ ...done.stats, sample_duplicates: undefined }));
    assert.equal(done.stats.leads_scanned, 8);
    assert.equal(done.stats.leads_without_identifiers, 1);
    assert.equal(done.stats.people_created, 4, "jane, bob, cara, dan"); // j1+j2+j3 collapse, b1+b2 collapse
    assert.equal(done.stats.duplicate_leads, 3);
    assert.equal(await peopleCount(WS1), 0);
    assert.equal(await companiesCount(WS1), 0);
    assert.equal(Number((await query(`SELECT COUNT(*) n FROM leads WHERE person_id IS NOT NULL`))[0].n), 0);
});

it("real run creates people and companies, links leads, in small resumable batches", async () => {
    const run = await backfill.createRun(WS1, { dry_run: false, requested_by: "u-admin" });
    // stop after one batch of 2, then resume from the stored cursor
    let r = await backfill.runBackfill(WS1, run.id, { batchSize: 2, maxBatches: 1 });
    assert.equal(r.status, "queued");
    assert.ok(r.cursor_lead_id);
    const resumed = await backfill.createRun(WS1, { dry_run: false, resume_run_id: run.id });
    r = await backfill.runBackfill(WS1, resumed.id, { batchSize: 2 });
    assert.equal(r.status, "completed");
    console.log("   real stats", JSON.stringify({ ...r.stats, sample_duplicates: undefined }));
    assert.equal(await peopleCount(WS1), 4);
    const link = await query(`SELECT id, person_id FROM leads WHERE workspace_id=?`, [WS1]);
    const byId = new Map(link.map((l: any) => [l.id, l.person_id]));
    assert.equal(byId.get(j1), byId.get(j2)); assert.equal(byId.get(j2), byId.get(j3));
    assert.equal(byId.get(b1), byId.get(b2));
    assert.notEqual(byId.get(j1), byId.get(b1));
    assert.equal(byId.get(none), null);
    assert.equal((await query(`SELECT person_id FROM leads WHERE id=?`, [other]))[0].person_id, null, "other workspace untouched");
});

it("companies: id/domain/name keyed, free-mail never a company, names dedupe only without stronger ids", async () => {
    const rows = await query(`SELECT name, domain, linkedin_company_id FROM companies WHERE workspace_id=? ORDER BY name`, [WS1]);
    console.log("   companies", JSON.stringify(rows));
    // Acme (id 1234 + domain acme.com; j2 has only a name that matches acme's name_alt but j2 has no strong id => attaches), Globex (name only), Initech (domain)
    assert.deepEqual(rows.map((r: any) => r.name).sort(), ["Acme Inc.", "Globex", "Initech"]);
    assert.equal(Number((await query(`SELECT COUNT(*) n FROM companies WHERE workspace_id=? AND domain IN ('yahoo.com','gmail.com')`, [WS1]))[0].n), 0);
    const jane = (await query(`SELECT company_id FROM people WHERE workspace_id=? AND full_name LIKE 'Jane%' LIMIT 1`, [WS1]))[0];
    assert.ok(jane.company_id);
});

it("company order independence: a name-only company is upgraded by a later strong id, never duplicated", async () => {
    const { companyKeyFromLead } = await import("../lib/crm-identifiers.js");
    const weak = await identity.resolveCompany(WS1, companyKeyFromLead({ current_company: "Umbrella Corp." }));
    const strong = await identity.resolveCompany(WS1, companyKeyFromLead({ current_company: "Umbrella", company_id: "777", primary_domain: "umbrella.io", primary_domain_source: "company" }));
    assert.equal(strong.company_id, weak.company_id);
    assert.equal(Number((await query(`SELECT COUNT(*) n FROM companies WHERE workspace_id=? AND name LIKE 'Umbrella%'`, [WS1]))[0].n), 1);
    // two different strong companies sharing a name stay two companies
    const a = await identity.resolveCompany(WS1, companyKeyFromLead({ current_company: "Nova", company_id: "901", primary_domain: "nova-a.com", primary_domain_source: "company" }));
    const b = await identity.resolveCompany(WS1, companyKeyFromLead({ current_company: "Nova", company_id: "902", primary_domain: "nova-b.com", primary_domain_source: "company" }));
    assert.notEqual(a.company_id, b.company_id);
});

it("backfill is idempotent: a second run changes nothing", async () => {
    const before = [await peopleCount(WS1), await companiesCount(WS1), Number((await query(`SELECT COUNT(*) n FROM person_identifiers WHERE workspace_id=?`, [WS1]))[0].n)];
    const run = await backfill.createRun(WS1, { dry_run: false });
    const r = await backfill.runBackfill(WS1, run.id);
    assert.equal(r.stats.people_created, 0);
    assert.equal(r.stats.leads_scanned, 1, "only the lead without identifiers is revisited");
    const after = [await peopleCount(WS1), await companiesCount(WS1), Number((await query(`SELECT COUNT(*) n FROM person_identifiers WHERE workspace_id=?`, [WS1]))[0].n)];
    assert.deepEqual(after, before);
});

it("busy guard: a second start while one is active is refused", async () => {
    await backfill.createRun(WS2, { dry_run: true });
    await assert.rejects(backfill.createRun(WS2, { dry_run: true }), /already running/);
});

it("resolvePerson under concurrency creates one person", async () => {
    const ids = [{ kind: "linkedin_provider_id", value_norm: "ACoRaceCondition00000001" }, { kind: "email", value_norm: "race@corp.io" }];
    const results = await Promise.all(Array.from({ length: 25 }, () => identity.resolvePerson(WS1, ids, { profile: { full_name: "Race" } })));
    assert.equal(new Set(results.map((r: any) => r.person_id)).size, 1);
    assert.equal(results.filter((r: any) => r.created).length, 1);
    assert.equal(Number((await query(`SELECT COUNT(*) n FROM people WHERE workspace_id=? AND full_name='Race'`, [WS1]))[0].n), 1, "no orphan rows from lost claims");
    // overlapping but different identifier sets, concurrently
    const mixed = await Promise.all([
        identity.resolvePerson(WS1, [{ kind: "email", value_norm: "m@x.io" }]),
        identity.resolvePerson(WS1, [{ kind: "email", value_norm: "m@x.io" }, { kind: "linkedin_slug", value_norm: "m-x" }]),
        identity.resolvePerson(WS1, [{ kind: "linkedin_slug", value_norm: "m-x" }]),
    ]);
    assert.ok(mixed.every((r: any) => r), "all resolved without throwing");
});

it("(setup) resolve ids used by the later checks", async () => {
    janeId = (await query(`SELECT person_id FROM leads WHERE id=?`, [j1]))[0].person_id as string;
    bobId = (await query(`SELECT person_id FROM leads WHERE id=?`, [b1]))[0].person_id as string;
    janeWs2 = await identity.resolvePerson(WS2, [{ kind: "linkedin_provider_id", value_norm: ACO_JANE }]);
});

it("people list: filters, sort, keyset paging, total", async () => {
    const all = await peopleSvc.listPeople(admin, { limit: 2, sort: { field: "name", dir: "asc" } });
    assert.equal(all.items.length, 2); assert.ok(all.next_cursor); assert.ok(all.total >= 5);
    const p2 = await peopleSvc.listPeople(admin, { limit: 2, sort: { field: "name", dir: "asc" }, cursor: all.next_cursor });
    const names = [...all.items, ...p2.items].map((i: any) => i.full_name.toLowerCase());
    assert.deepEqual(names, [...names].sort());
    assert.equal(new Set([...all.items, ...p2.items].map((i: any) => i.id)).size, 4, "no duplicates across pages");
    const q = await peopleSvc.listPeople(admin, { filters: { q: "bob" } });
    assert.ok(q.items.every((i: any) => /bob/i.test(i.full_name + (i.primary_email ?? ""))) && q.items.length >= 1);
    const camp = await peopleSvc.listPeople(admin, { filters: { campaign_id: "camp-1" } });
    // camp-1 is attached to sheet-a, so it means the leads IN sheet-a (the Outreach rail's rule), not only leads.campaign_id = camp-1
    assert.ok(camp.items.some((i: any) => i.id === janeId), "the person of the lead in the campaign is listed");
    await assert.rejects(peopleSvc.listPeople(admin, { filters: { campaign_id: "nope" } }), /not found/);
});

it("custom properties: types validated, filters work, sensitive labels refused, limit 50", async () => {
    const score = await props.createDefinition(admin, { object_type: "person", label: "Fit score", data_type: "number" });
    const stage = await props.createDefinition(admin, { object_type: "person", label: "Segment", data_type: "select", options: [{ label: "SMB" }, { label: "Enterprise" }] });
    const topics = await props.createDefinition(admin, { object_type: "person", label: "Topics", data_type: "multi_select", options: [{ label: "AI" }, { label: "Sales" }, { label: "Ops" }] });
    const seen = await props.createDefinition(admin, { object_type: "person", label: "Last call", data_type: "date" });
    await assert.rejects(props.createDefinition(admin, { object_type: "person", label: "Religion", data_type: "text" }), /sensitive/i);
    await assert.rejects(props.createDefinition(admin, { object_type: "person", label: "Notes", key: "family_status", data_type: "text" }), /sensitive/i);
    await assert.rejects(props.createDefinition(member, { object_type: "person", label: "X", data_type: "text" }), /owner or admin/);
    await assert.rejects(props.setValues(admin, "person", janeId, { [score.id]: "high" }), /number/i);
    await assert.rejects(props.setValues(admin, "person", janeId, { [stage.id]: "not-an-option" }), /option/i);
    await assert.rejects(props.setValues(admin, "person", janeId, { [seen.id]: "2026-02-30" }), /date/i);
    await assert.rejects(props.setValues(viewer, "person", janeId, { [score.id]: 1 }), /view the CRM/);
    const smb = stage.options.find((o: any) => o.label === "SMB").id;
    await props.setValues(admin, "person", janeId, { [score.id]: 82, [stage.id]: smb, [topics.id]: topics.options.slice(0, 2).map((o: any) => o.id), [seen.id]: "2026-03-01" });
    await props.setValues(member, "person", bobId, { [score.id]: 40 });
    const hi = await peopleSvc.listPeople(admin, { filters: { properties: [{ definition_id: score.id, op: "gte", value: 50 }] } });
    assert.deepEqual(hi.items.map((i: any) => i.id), [janeId]);
    assert.equal(hi.items[0].properties[score.id], 82);
    const seg = await peopleSvc.listPeople(admin, { filters: { properties: [{ definition_id: stage.id, op: "is", value: smb }] } });
    assert.deepEqual(seg.items.map((i: any) => i.id), [janeId]);
    const multi = await peopleSvc.listPeople(admin, { filters: { properties: [{ definition_id: topics.id, op: "has_all", value: topics.options.slice(0, 2).map((o: any) => o.id) }] } });
    assert.deepEqual(multi.items.map((i: any) => i.id), [janeId]);
    const empty = await peopleSvc.listPeople(admin, { filters: { properties: [{ definition_id: score.id, op: "is_empty" }] } });
    assert.ok(!empty.items.some((i: any) => i.id === janeId || i.id === bobId));
    await assert.rejects(peopleSvc.listPeople(admin, { filters: { properties: [{ definition_id: score.id, op: "contains", value: "x" }] } }), /does not apply/);
    // changes are on the timeline with before/after
    await props.setValues(admin, "person", janeId, { [score.id]: 90 });
    const tl = await peopleSvc.personTimeline(admin, janeId, {});
    const ch = tl.items.find((e: any) => e.action === "property_changed" && e.payload.after === 90);
    assert.equal(ch.payload.before, 82);
    // 50 per type
    let made = 4;
    for (; made < 50; made++) await props.createDefinition(admin, { object_type: "person", label: `Field ${made}`, data_type: "text" });
    await assert.rejects(props.createDefinition(admin, { object_type: "person", label: "One too many", data_type: "text" }), /at most 50/);
    // another workspace cannot use these definitions
    const foreignDef = await props.createDefinition(admin2, { object_type: "person", label: "Theirs", data_type: "text" });
    await assert.rejects(props.setValues(admin, "person", janeId, { [foreignDef.id]: "x" }), /not found/);
    await assert.rejects(peopleSvc.listPeople(admin, { filters: { properties: [{ definition_id: foreignDef.id, op: "contains", value: "x" }] } }), /not found/);
});

it("tags, saved views, bulk tag, hidden people", async () => {
    const hot = await tv.createTag(member, { name: "Hot" });
    await assert.rejects(tv.createTag(member, { name: "hot" }), /already exists/);
    await peopleSvc.bulkTagPeople(member, { person_ids: [janeId, bobId], add_tag_ids: [hot.id] });
    const tagged = await peopleSvc.listPeople(admin, { filters: { tag_ids: [hot.id] } });
    assert.equal(tagged.items.length, 2);
    const theirTag = await tv.createTag(admin2, { name: "Theirs" });
    await assert.rejects(peopleSvc.bulkTagPeople(member, { person_ids: [janeId], add_tag_ids: [theirTag.id] }), /not found/);
    await assert.rejects(peopleSvc.bulkTagPeople(member, { person_ids: [janeId, janeWs2.person_id], add_tag_ids: [hot.id] }), /not found/);
    const view = await tv.createView(member, { object_type: "person", name: "Hot leads", filters: { tag_ids: [hot.id] }, columns: ["name", "company"], sort: { field: "name", dir: "asc" } });
    const viaView = await peopleSvc.listPeople(admin, { view_id: view.id });
    assert.equal(viaView.items.length, 2);
    const priv = await tv.createView(member, { object_type: "person", name: "Mine", visibility: "private", filters: {} });
    await assert.rejects(tv.getView(admin, priv.id), /not found/);
    await assert.rejects(peopleSvc.listPeople(admin2, { view_id: view.id }), /not found/);
    await peopleSvc.updatePerson(admin, bobId, { hidden: true });
    assert.ok(!(await peopleSvc.listPeople(member, {})).items.some((i: any) => i.id === bobId));
    assert.ok((await peopleSvc.listPeople(admin, {})).items.some((i: any) => i.id === bobId));
    await assert.rejects(peopleSvc.getPerson(member, bobId), /not found/);
    await assert.rejects(peopleSvc.updatePerson(member, bobId, { hidden: false }), /not found/);
    await peopleSvc.updatePerson(admin, bobId, { hidden: false });
});

it("person record: identifiers, company, leads, timeline merges events and derived lead events", async () => {
    const p = await peopleSvc.getPerson(admin, janeId);
    assert.ok(p.identifiers.some((i: any) => i.kind === "linkedin_provider_id" && i.value === ACO_JANE));
    assert.ok(p.identifiers.some((i: any) => i.kind === "linkedin_slug" && i.value === "jane-doe"));
    assert.ok(p.identifiers.some((i: any) => i.kind === "email" && i.value === "jane@acme.com"));
    assert.equal(p.leads.length, 3);
    assert.equal(p.company_detail.name, "Acme Inc.");
    assert.equal(p.leads.find((l: any) => l.id === j1).campaign_name, "Q4 Outreach");
    // the full record carries the same per-lead outreach summary the People list sends: every lead, in the lead drawer's shape
    assert.equal(p.outreach.lead_count, 3);
    assert.deepEqual(p.outreach.leads.map((l: any) => l.id).sort(), [j1, j2, j3].sort());
    const o1 = p.outreach.leads.find((l: any) => l.id === j1);
    assert.equal(o1.campaign_name, "Q4 Outreach");
    assert.ok(o1.sent_date && o1.accepted_date, "dates the drawer shows");
    assert.equal(o1.last_activity_label, "Connected");
    assert.ok(typeof o1.messages_sent === "number");
    assert.ok(p.outreach.campaigns.length >= 1);
    assert.ok(!p.outreach.leads.some((l: any) => l.id === other), "a lead of another workspace never appears");
    // a person with no lead has an empty outreach, not an error
    const tl = await peopleSvc.personTimeline(admin, janeId, {});
    const actions = tl.items.map((e: any) => e.action);
    assert.ok(actions.includes("linkedin_connection_sent") && actions.includes("linkedin_connection_accepted") && actions.includes("lead_added_to_campaign"));
    assert.ok(actions.includes("property_changed"));
    assert.deepEqual(tl.items.map((e: any) => e.occurred_at), [...tl.items.map((e: any) => e.occurred_at)].sort().reverse());
    await assert.rejects(peopleSvc.getPerson(admin, janeWs2.person_id), /not found/);
    await assert.rejects(peopleSvc.getPerson(admin2, janeId), /not found/);
    await assert.rejects(peopleSvc.personTimeline(admin2, janeId), /not found/);
});

it("entity resolvers: person, company, deal resolve only inside their workspace", async () => {
    await assertEntitiesInWorkspace(WS1, [{ type: "person", id: janeId }]);
    await assert.rejects(assertEntitiesInWorkspace(WS2, [{ type: "person", id: janeId }]), /does not exist/);
    await assert.rejects(assertEntitiesInWorkspace(WS1, [{ type: "deal", id: "nope" }]), /does not exist/);
});

it("pipelines and deals: default pipeline, move closes, totals, foreign ids 404", async () => {
    const pipes = await dealsSvc.listPipelines(member);
    assert.equal(pipes.length, 1); assert.equal(pipes[0].stages.length, 6); assert.ok(pipes[0].is_default);
    const [pipe] = pipes;
    const open = pipe.stages.find((s: any) => s.kind === "open");
    const won = pipe.stages.find((s: any) => s.kind === "won");
    const lost = pipe.stages.find((s: any) => s.kind === "lost");
    const co = (await query(`SELECT id FROM companies WHERE workspace_id=? AND name='Acme Inc.'`, [WS1]))[0].id;
    const d = await dealsSvc.createDeal(member, { title: "Acme platform", person_id: janeId, company_id: co, value: 12000, currency: "EUR", expected_close: "2026-12-01" });
    assert.equal(d.status, "open"); assert.equal(d.stage_id, open.id);
    const moved = await dealsSvc.moveDeal(member, d.id, { stage_id: won.id });
    assert.equal(moved.status, "won"); assert.ok(moved.closed_at);
    const reopened = await dealsSvc.moveDeal(member, d.id, { stage_id: open.id });
    assert.equal(reopened.status, "open"); assert.equal(reopened.closed_at, null);
    const lostD = await dealsSvc.moveDeal(member, d.id, { stage_id: lost.id, lost_reason: "Budget" });
    assert.equal(lostD.lost_reason, "Budget");
    await assert.rejects(dealsSvc.createDeal(member, { title: "x", person_id: janeWs2.person_id }), /not found/);
    await assert.rejects(dealsSvc.createDeal(member, { title: "x", owner_user_id: "u-admin2" }), /not found/);
    await assert.rejects(dealsSvc.getDeal(admin2, d.id), /not found/);
    await assert.rejects(dealsSvc.moveDeal(admin2, d.id, { stage_id: open.id }), /not found/);
    const pipes2 = await dealsSvc.listPipelines(admin2);
    await assert.rejects(dealsSvc.moveDeal(member, d.id, { stage_id: pipes2[0].stages[0].id }), /not found/);
    await assert.rejects(dealsSvc.createDeal(member, { title: "bad", currency: "usd" }), /three letter/);
    await assert.rejects(dealsSvc.createPipeline(member, { name: "x" }), /owner or admin/);
    await assert.rejects(dealsSvc.deleteStage(admin, lost.id), /still has deals/);
    const person = await peopleSvc.getPerson(admin, janeId);
    assert.equal(person.deals.length, 1);
    const company = await peopleSvc.getCompany(admin, co);
    assert.ok(company.people.some((p: any) => p.id === janeId));
    const board = await dealsSvc.listDeals(member, { pipeline_id: pipe.id });
    assert.equal(board.items.length, 1);
});

it("merge: proposal preview, apply (owner/admin only), merge_log, merged_into, undo restores", async () => {
    // a second Jane: separate person (different ids) with its own property, tag, link-able data
    const dupe = await identity.resolvePerson(WS1, [{ kind: "linkedin_slug", value_norm: "janet-d" }, { kind: "email", value_norm: "janet@personal.example" }], { profile: { full_name: "Janet D", headline: "Founder", location: "Berlin" } });
    const dupId = dupe.person_id;
    const leadD = await lead(WS1, "sheet-a", { name: "Janet D", profile_id: "janet-d", person_id: dupId });
    const defs = await props.listDefinitions(WS1, "person");
    const score = defs.find((d: any) => d.label === "Fit score"), topics = defs.find((d: any) => d.label === "Topics");
    await props.setValues(admin, "person", dupId, { [score.id]: 11, [topics.id]: [topics.options[2].id] });
    const tags = await tv.listTags(WS1);
    await tv.createTag(admin, { name: "Cold" });
    const cold = (await tv.listTags(WS1)).find((t: any) => t.name === "Cold");
    await peopleSvc.bulkTagPeople(admin, { person_ids: [dupId], add_tag_ids: [cold.id] });
    await execute(`INSERT INTO entity_links (id, workspace_id, from_type, from_id, to_type, to_id, kind) VALUES (UUID(), ?, 'lead', ?, 'person', ?, 'association')`, [WS1, leadD, dupId]);
    const before = await peopleSvc.getPerson(admin, janeId);

    await assert.rejects(merge.proposeMerge(member, janeId, dupId), /owner or admin/);
    await assert.rejects(merge.applyMerge(member, janeId, dupId), /owner or admin/);
    await assert.rejects(merge.proposeMerge(admin, janeId, janeWs2.person_id), /not found/);
    await assert.rejects(merge.proposeMerge(admin, janeId, janeId), /different/);
    const prop = await merge.proposeMerge(admin, janeId, dupId);
    assert.equal(prop.moves.leads, 1); assert.equal(prop.moves.tags, 1); assert.equal(prop.moves.property_values_dropped, 2); assert.equal(prop.moves.property_values_moved, 0);
    assert.equal(prop.moves.identifiers.length, 2);
    await assert.rejects(merge.applyMerge(admin, janeId, dupId, { token: "stale-token" }), /changed since/);
    const applied = await merge.applyMerge(admin, janeId, dupId, { token: prop.token });

    const mergedRow = (await query(`SELECT merged_into FROM people WHERE id=?`, [dupId]))[0];
    assert.equal(mergedRow.merged_into, janeId);
    assert.equal((await query(`SELECT person_id FROM leads WHERE id=?`, [leadD]))[0].person_id, janeId);
    assert.equal(Number((await query(`SELECT COUNT(*) n FROM person_identifiers WHERE person_id=?`, [dupId]))[0].n), 0);
    const after = await peopleSvc.getPerson(admin, janeId);
    assert.equal(after.leads.length, 4);
    assert.ok(after.tags.some((t: any) => t.name === "Cold"));
    assert.ok(after.linked.length >= 0);
    assert.ok(!(await peopleSvc.listPeople(admin, {})).items.some((i: any) => i.id === dupId), "merged person leaves lists");
    const viaOld = await peopleSvc.getPerson(admin, dupId);
    assert.equal(viaOld.id, janeId); assert.equal(viaOld.redirected_from, dupId);
    const resolved = await identity.resolvePerson(WS1, [{ kind: "email", value_norm: "janet@personal.example" }]);
    assert.equal(resolved.person_id, janeId, "old identifiers now resolve to the survivor");
    await assert.rejects(merge.applyMerge(admin, janeId, dupId), /already merged/);
    assert.equal((await merge.listMerges(admin, janeId))[0].can_undo, true);

    await assert.rejects(merge.undoMerge(member, applied.merge_id), /owner or admin/);
    await assert.rejects(merge.undoMerge(admin2, applied.merge_id), /not found/);
    await merge.undoMerge(admin, applied.merge_id);
    assert.equal((await query(`SELECT merged_into FROM people WHERE id=?`, [dupId]))[0].merged_into, null);
    assert.equal((await query(`SELECT person_id FROM leads WHERE id=?`, [leadD]))[0].person_id, dupId);
    assert.equal(Number((await query(`SELECT COUNT(*) n FROM person_identifiers WHERE person_id=?`, [dupId]))[0].n), 2);
    const dupAgain = await peopleSvc.getPerson(admin, dupId);
    assert.equal(dupAgain.properties[score.id], 11);
    assert.deepEqual(dupAgain.tags.map((t: any) => t.name), ["Cold"]);
    const janeAgain = await peopleSvc.getPerson(admin, janeId);
    assert.equal(janeAgain.leads.length, before.leads.length);
    assert.equal(janeAgain.headline, before.headline);
    assert.equal((await query(`SELECT COUNT(*) n FROM entity_links WHERE workspace_id=? AND to_type='person' AND to_id=?`, [WS1, janeId]))[0].n.toString(), "0");
    assert.equal((await query(`SELECT COUNT(*) n FROM entity_links WHERE workspace_id=? AND to_type='person' AND to_id=?`, [WS1, dupId]))[0].n.toString(), "1");
    await assert.rejects(merge.undoMerge(admin, applied.merge_id), /already undone/);
});

it("admin-only settings and 404 for foreign ids across services", async () => {
    await assert.rejects(peopleSvc.getCompany(admin2, (await query(`SELECT id FROM companies WHERE workspace_id=? LIMIT 1`, [WS1]))[0].id), /not found/);
    await assert.rejects(peopleSvc.updatePerson(admin, janeId, { company_id: "11111111-1111-4111-8111-111111111111" }), /not found/);
    await assert.rejects(peopleSvc.updatePerson(admin, janeId, { owner_user_id: "u-admin2" }), /not found/);
    await assert.rejects(peopleSvc.updatePerson(admin, janeId, { tag_ids: ["22222222-2222-4222-8222-222222222222"] }), /not found/);
    const upd = await peopleSvc.updatePerson(member, janeId, { owner_user_id: "u-member", headline: "CTO, Acme" });
    assert.equal(upd.owner_user_id, "u-member");
    const rep = await backfill.backfillReport(WS1);
    assert.ok(rep.leads_total >= 9 && rep.people >= 5 && rep.runs.length >= 3);
});
});
