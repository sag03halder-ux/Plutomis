// Local harness for the browser test of the LinkedIn and task tools: the REAL meeting notes pairing and extension routes and services on a
// throwaway MariaDB, the REAL Unipile account client against a local fake Unipile (no real Unipile, no LinkedIn), and the two page
// importers replaced by recorders (they would call Unipile search). Not shipped. Run with tsx from v2:
//   DATABASE_URL=mysql://... EXT_HARNESS_PORT=24575 node_modules/.bin/tsx extension/meeting-notes/test/e2e/tools-harness.mts
import Fastify from "fastify";
import path from "node:path";
import { randomUUID } from "node:crypto";

const API = path.resolve(import.meta.dirname, "../../../../appwrite-functions/api-server/src");
const PORT = Number(process.env.EXT_HARNESS_PORT || 24575);
const WS = "ext-e2e-tools", USER = "ext-e2e-user", OWNER = "ext-e2e-owner";
process.env.EXTENSION_LINKEDIN = "true";

const { FakeUnipileAccounts } = await import(`${API}/tests/helpers/fake-unipile-accounts.ts`);
const fake = await new FakeUnipileAccounts().start();
process.env.UNIPILE_API_URL = fake.url;
process.env.UNIPILE_API_KEY = "harness-unipile-key";
const { execute, query, queryOne } = await import("@plutomis/db");
const dev = await import(`${API}/services/meeting-notes/devices.service.js`);
const connect = await import(`${API}/services/extension/linkedin-connect.service.js`);

const logLines: string[] = [];
const importerCalls: any[] = [];
const app = Fastify({ logger: { level: "trace", stream: { write: (m: string) => void logLines.push(m) } } as any });
app.register((await import("@fastify/rate-limit")).default, { global: false });
app.decorate("authenticate", async (_r: any, reply: any) => reply.code(401).send({ success: false }));
app.addHook("onRequest", async (req, reply) => {
  reply.header("access-control-allow-origin", "*");
  reply.header("access-control-allow-headers", "content-type,authorization");
  reply.header("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  if (req.method === "OPTIONS") return reply.code(204).send();
});
await app.register((await import(`${API}/routes/meeting-notes/index.js`)).default);
await app.register((await import(`${API}/routes/extension/index.js`)).default, {
  connectPerMinute: 100,
  importers: () => ({
    urlSearch: async (input: any) => (importerCalls.push({ kind: "url", input }), { success: true, message: "URL import started in background" }),
    postEngagers: async (input: any) => (importerCalls.push({ kind: "post", input }), { success: true, imported_count: 0 }),
  }),
});

const ids: Record<string, string> = {};
app.post("/__/reset", async () => {
  for (const t of ["linkedin_accounts", "leads", "lead_sheets", "campaigns", "people", "person_identifiers", "lead_scores", "inbox_conversation_preview", "tasks", "entity_links", "import_runs", "extension_device_scopes", "extension_linkedin_pending", "extension_page_saves", "meeting_notes_devices", "meeting_notes_pairings", "meeting_notes_consents", "workspace_members", "booking_pages", "activity_events", "notifications", "search_index"]) await execute(`DELETE FROM ${t} WHERE workspace_id = ?`, [WS]).catch(() => undefined);
  await execute(`DELETE FROM workspaces WHERE id = ?`, [WS]);
  await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'Acme Sales', ?)`, [WS, OWNER]);
  await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api'), (?, ?, 'owner', 'api')`, [WS, USER, WS, OWNER]);
  await execute(`DELETE FROM \`user\` WHERE id IN (?, ?) OR email IN ('e2e-max@acme.test', 'e2e-olivia@acme.test')`, [USER, OWNER]);
  await execute(`INSERT INTO \`user\` (id, name, email) VALUES (?, 'Max Member', 'e2e-max@acme.test'), (?, 'Olivia Owner', 'e2e-olivia@acme.test')`, [USER, OWNER]);
  fake.reset();
  fake.accounts.clear();
  connect.clearHealthCache();
  importerCalls.length = 0;
  logLines.length = 0;
  // the person's LinkedIn account, signed out at Unipile (session expired)
  ids.account = randomUUID();
  fake.addAccount({ id: "acc-max", providerId: "ACoAAMax0001", publicIdentifier: "max-member", name: "Max Member", status: "CREDENTIALS" });
  await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at, updated_at) VALUES (?, ?, 'acc-max', 'ACoAAMax0001', ?, 'Max Member', 'active', NOW(3), NOW(3))`, [ids.account, WS, USER]);
  ids.campaignOnAccount = randomUUID();
  await execute(`INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_id) VALUES (?, ?, 'Q4 founders', 'paused', ?)`, [ids.campaignOnAccount, WS, ids.account]);
  ids.sheet = randomUUID(); ids.running = randomUUID(); ids.draftSheet = randomUUID(); ids.draft = randomUUID(); ids.active = randomUUID();
  await execute(`INSERT INTO lead_sheets (id, workspace_id, name, lead_count, updated_at) VALUES (?, ?, 'Founders in Berlin', 1, NOW(3)), (?, ?, 'Running outreach list', 40, NOW(3)), (?, ?, 'Pilot prospects', 0, NOW(3))`, [ids.sheet, WS, ids.running, WS, ids.draftSheet, WS]);
  await execute(`INSERT INTO campaigns (id, workspace_id, name, status, lead_sheet_id) VALUES (?, ?, 'Pilot outreach', 'draft', ?), (?, ?, 'Live outreach', 'active', ?)`, [ids.draft, WS, ids.draftSheet, ids.active, WS, ids.running]);
  ids.person = randomUUID(); ids.lead = randomUUID();
  await execute(`INSERT INTO people (id, workspace_id, full_name, owner_user_id) VALUES (?, ?, 'Priya Nair', ?)`, [ids.person, WS, OWNER]);
  await execute(`INSERT INTO person_identifiers (id, workspace_id, person_id, kind, value_norm) VALUES (?, ?, ?, 'linkedin_slug', 'priya-nair-12ab')`, [randomUUID(), WS, ids.person]);
  await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, profile_url, name, headline, status, notes, person_id) VALUES (?, ?, ?, 'priya-nair-12ab', 'https://www.linkedin.com/in/priya-nair-12ab', 'Priya Nair', 'Head of Sales at Northwind', 'pending', '2026-11-02: Met at SaaStr, interested in a pilot', ?)`, [ids.lead, WS, ids.sheet, ids.person]);
  await execute(`INSERT INTO lead_scores (id, workspace_id, lead_id, total_score, score_grade) VALUES (?, ?, ?, 82, 'A')`, [randomUUID(), WS, ids.lead]);
  await execute(`INSERT INTO inbox_conversation_preview (workspace_id, conversation_key, lead_id, last_text, last_at, last_from) VALUES (?, 'li:e2e-chat', ?, 'Sounds good, Tuesday works for a call', NOW(3), 'them')`, [WS, ids.lead]);
  await execute(`INSERT INTO booking_pages (id, workspace_id, host_user_id, slug, is_enabled) VALUES (?, ?, ?, 'max-member', 1)`, [randomUUID(), WS, USER]).catch(() => undefined);
  return ids;
});
app.post("/__/pairing-code", async (req: any) => ({ code: (await dev.startPairing({ workspaceId: WS, userId: req.body?.user ?? USER, role: "member" })).code }));
app.post("/__/flag/:on", async (req: any) => ((process.env.EXTENSION_LINKEDIN = req.params.on === "1" ? "true" : "false"), { ok: true }));
app.post("/__/unipile/next/:which", async (req: any) => ((req.params.which === "reconnect" ? fake.nextReconnect : fake.nextConnect).push(req.body), { ok: true }));
app.get("/__/unipile/requests", async () => fake.requests.map((r: any) => ({ method: r.method, path: r.path, body: r.body })));
app.get("/__/state", async () => ({
  accounts: await query(`SELECT id, account_id, provider_id, status, user_id FROM linkedin_accounts WHERE workspace_id = ?`, [WS]),
  campaignOnAccount: await queryOne(`SELECT linkedin_account_id FROM campaigns WHERE id = ?`, [ids.campaignOnAccount]),
  tasks: await query(`SELECT title, description_md, due_at FROM tasks WHERE workspace_id = ?`, [WS]),
  leads: await query(`SELECT name, lead_sheet_id, profile_id, notes FROM leads WHERE workspace_id = ?`, [WS]),
  sheets: await query(`SELECT id, name, type, search_url, post_url FROM lead_sheets WHERE workspace_id = ?`, [WS]),
  campaigns: await query(`SELECT id, name, status FROM campaigns WHERE workspace_id = ?`, [WS]),
  saves: await query(`SELECT page_kind, page_url, result FROM extension_page_saves WHERE workspace_id = ?`, [WS]),
  devices: await query(`SELECT id, revoked_at FROM meeting_notes_devices WHERE workspace_id = ?`, [WS]),
  importerCalls,
}));
app.get("/__/scan", async (req: any) => {
  // every text column of every table: does the needle appear anywhere in the database?
  const needle = String(req.query.needle ?? "");
  if (needle.length < 12) return { error: "needle too short" };
  const cols = await query<any>(`SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE IN ('varchar','char','text','mediumtext','longtext','tinytext','json')`);
  const byTable = new Map<string, string[]>();
  for (const r of cols) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r.c]);
  const hits: string[] = [];
  for (const [t, cs] of byTable) {
    const n = await queryOne<any>(`SELECT COUNT(*) AS n FROM \`${t}\` WHERE ${cs.map((c) => `\`${c}\` LIKE ?`).join(" OR ")}`, cs.map(() => `%${needle}%`)).catch(() => ({ n: 0 }));
    if (Number(n?.n) > 0) hits.push(t);
  }
  return { tables: byTable.size, hits };
});
app.post("/__/break", async () => { const a = fake.accounts.get("acc-max"); if (a) a.status = "CREDENTIALS"; connect.clearHealthCache(); return { ok: true }; });
app.get("/__/log", async () => ({ lines: logLines }));
await app.listen({ port: PORT, host: "127.0.0.1" });
console.log(`tools harness ready on ${PORT}; fake unipile ${fake.url}`);
