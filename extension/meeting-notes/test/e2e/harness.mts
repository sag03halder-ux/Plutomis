// Local harness for the browser test of the extension: the REAL meeting notes routes and services on a throwaway MariaDB, a fake Whisper
// that answers with the providers' real verbose_json, and a few control endpoints for the test. Not shipped. Run with tsx from v2:
//   DATABASE_URL=mysql://... MN_HARNESS_PORT=4180 node_modules/.bin/tsx extension/meeting-notes/test/e2e/harness.mts
import Fastify from "fastify";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const API = path.resolve(import.meta.dirname, "../../../../appwrite-functions/api-server/src");
const PORT = Number(process.env.MN_HARNESS_PORT || 4180);
const WS = "ext-e2e-ws", USER = "ext-user";
const tmp = mkdtempSync(path.join(os.tmpdir(), "mn-e2e-audio-"));
process.env.MEETING_NOTES_TMP_DIR = tmp;
process.env.BOOKING_TOKEN_SECRET = "harness-secret-0123456789abcdef";
process.env.GROQ_API_KEY = "harness-groq-key";
process.env.OPENAI_API_KEY = "harness-openai-key";

const { execute, query, queryOne } = await import("@plutomis/db");
const { FakeWhisper } = await import(`${API}/tests/helpers/fake-whisper.ts`);
const fake = await new FakeWhisper().start();
process.env.GROQ_WHISPER_URL = fake.groqUrl;
process.env.OPENAI_WHISPER_URL = fake.openaiUrl;
fake.texts = [];
const dev = await import(`${API}/services/meeting-notes/devices.service.js`);
const queue = await import(`${API}/services/meeting-notes/queue.js`);
const pipeline = await import(`${API}/services/meeting-notes/pipeline.js`);
const transcribe = await import(`${API}/services/meeting-notes/transcribe.js`);
const settings = await import(`${API}/services/meeting-notes/settings.service.js`);

// ---- a fake Google Calendar behind the REAL calendar connector (provider, token refresh, events.list, the filters), for the automatic recording test ----
const { FakeGoogle } = await import(`${API}/tests/helpers/fake-google.ts`);
const { MemoryCalendarStore } = await import(`${API}/tests/helpers/memory-calendar-store.ts`);
const { GoogleCalendarProvider } = await import(`${API}/services/calendar/providers/google.js`);
const { exchangeAuthorizationCode, newPkcePair } = await import(`${API}/services/calendar/providers/google-oauth.js`);
const { SCOPES_OPTION_A } = await import(`${API}/services/calendar/config.js`);
const { registerCalendarProvider } = await import(`${API}/services/calendar/provider.js`);
const calMeetings = await import(`${API}/services/meeting-notes/calendar-meetings.service.js`);
const CAL_EMAIL = "ext-user@acme.test";
const google = new FakeGoogle();
google.addAccount(CAL_EMAIL);
const calStore = new MemoryCalendarStore();
const calCfg: any = { enabled: true, clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: "https://api.test/cb", scopes: SCOPES_OPTION_A, appUrl: "https://app.test", allowedReturnOrigins: ["https://app.test"] };
registerCalendarProvider(new GoogleCalendarProvider({ store: calStore, fetchImpl: google.fetch as any, config: () => calCfg, sleep: async () => {} }));
let calConnId = "";

const logLines: string[] = [];
const stream = { write: (m: string) => void logLines.push(m) };

for (const t of ["calendar_connections", "meeting_transcripts", "meeting_summaries", "meeting_recording_chunks", "meeting_recordings", "meeting_notes_devices", "meeting_notes_pairings", "meeting_notes_consents", "meeting_notes_usage", "meeting_notes_settings", "bookings", "search_index", "activity_events", "notifications", "workspace_members"]) await execute(`DELETE FROM ${t} WHERE workspace_id = ?`, [WS]).catch(() => undefined);
await execute(`DELETE FROM workspaces WHERE id = ?`, [WS]);
await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'Acme Sales', ?)`, [WS, USER]);
await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api')`, [WS, USER]);

const iso = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");
async function booking(startsFromNowMin: number, attendee: string, meetUrl: string | null, minutes = 30) {
  const id = randomUUID();
  const s = Date.now() + startsFromNowMin * 60_000;
  await execute(`INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, attendee_name, attendee_timezone, starts_at, ends_at, status, source, idempotency_key, location_kind, meet_url, ics_uid) VALUES (?, ?, ?, ?, ?, 'UTC', ?, ?, 'confirmed', 'manual', ?, 'meet', ?, ?)`, [id, WS, randomUUID(), USER, attendee, iso(s), iso(s + minutes * 60_000), `i-${id}`, meetUrl, `u-${id}`]);
  return id;
}

async function connectCalendar(scopes: "full" | "freebusy" | "none" = "full") {
  await execute(`DELETE FROM calendar_connections WHERE workspace_id = ? AND user_id = ?`, [WS, USER]);
  if (scopes === "none") return;
  const pkce = newPkcePair();
  const tokens = await exchangeAuthorizationCode(google.fetch as any, calCfg, { code: google.issueCode(CAL_EMAIL, { codeChallenge: pkce.challenge, redirectUri: calCfg.redirectUri }), codeVerifier: pkce.verifier });
  const rec = await calStore.upsertConnection({ workspaceId: WS, userId: USER, provider: "google", accountEmail: CAL_EMAIL, scopes: tokens.scopes, refreshToken: tokens.refreshToken!, accessToken: tokens.accessToken, accessTokenExpiresAt: new Date(Date.now() + 3_000_000) });
  calConnId = rec.id;
  await execute(`INSERT INTO calendar_connections (id, workspace_id, user_id, provider, account_email, scopes, status) VALUES (?, ?, ?, 'google', ?, ?, 'active')`, [rec.id, WS, USER, CAL_EMAIL, scopes === "freebusy" ? "https://www.googleapis.com/auth/calendar.events.freebusy" : (tokens.scopes as string[]).join(" ")]);
}

let holdJobs = true;
const held: any[] = [];
let chunkFailures = 0;
const runJob = async (job: any) => pipeline.runProcessJob(job.data, { transcribe: transcribe.createWhisperTranscriber({ sleep: async () => {} }), llm: async () => ({ text: JSON.stringify({ title: "Pricing call with Priya", summary: "Priya liked the pilot and asked about SSO.", action_items: [{ text: "Send the pilot quote", owner: "you", due_hint: "Friday" }], objections: [{ text: "Budget is tight this quarter", response: "Offered a smaller pilot" }], questions: ["Is there SSO?"], next_steps: ["Demo on Tuesday"], suggested_outcome: "held", outcome_reason: "Both sides spoke." }), tokensIn: 1, tokensOut: 1, model: "harness-llm" }) }, { info() {}, warn() {}, error() {} });
queue.installMeetingNotesQueue(async (name: string, data: any) => {
  const job = { name, data };
  if (holdJobs) held.push(job);
  else if (name === queue.MEETING_NOTES_PROCESS_JOB) void runJob(job);
});

const app = Fastify({ logger: { level: "info", stream } as any, bodyLimit: 50 * 1024 * 1024 });
app.register((await import("@fastify/rate-limit")).default, { global: false });
app.decorate("authenticate", async (request: any) => { request.auth = { userId: String(request.headers["x-test-user"] ?? USER) }; });
app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 50 * 1024 * 1024 }, (_r: any, body: any, done: any) => done(null, body));
app.addHook("onRequest", async (req, reply) => {
  reply.header("access-control-allow-origin", "*");
  reply.header("access-control-allow-headers", "content-type,x-workspace-id,x-test-user,authorization,x-chunk-sha256");
  reply.header("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  if (req.method === "OPTIONS") return reply.code(204).send();
  if (chunkFailures > 0 && req.method === "PUT" && req.url.includes("/chunks/")) {
    chunkFailures--;
    return reply.code(503).send({ success: false, error: { code: "unavailable", message: "busy" } });
  }
});
await app.register((await import(`${API}/routes/meeting-notes/index.js`)).default);

// ---- control endpoints (the test only) ----
app.post("/__/reset", async () => {
  await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ?`, [WS]);
  await execute(`DELETE FROM meeting_notes_devices WHERE workspace_id = ?`, [WS]);
  await execute(`DELETE FROM meeting_notes_consents WHERE workspace_id = ?`, [WS]);
  await execute(`DELETE FROM bookings WHERE workspace_id = ?`, [WS]);
  await settings.putSettings(WS, USER, { monthly_minutes_cap: 600, retention_days: 365, allow_auto_record: false });
  for (const e of google.eventsOf(CAL_EMAIL)) if (e.status !== "cancelled") google.deleteEvent(CAL_EMAIL, e.id);
  google.clearRules();
  calMeetings.clearCalendarMeetingsCache();
  await connectCalendar("full");
  held.length = 0; holdJobs = true; chunkFailures = 0; logLines.length = 0; fake.reset();
  fake.texts = [["Hi Priya, thanks for joining", "Let us talk about the pilot"], ["Sounds good to me", "What about single sign on"], ["We can do that", "I will send the quote"]];
  const live = await booking(-5, "Priya Nair", "https://meet.google.com/abc-defg-hij");
  const later = await booking(180, "Omar Haddad", "https://meet.google.com/xyz-wxyz-xyz");
  const other = await booking(-3, "Lena Fischer", "https://meet.google.com/qqq-rrrr-sss");
  return { live, later, other };
});
// calendar controls: seed an event on the person's primary calendar as Google would show it
app.post("/__/auto/clear", async () => {
  await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ?`, [WS]);
  await execute(`DELETE FROM bookings WHERE workspace_id = ?`, [WS]);
  for (const d of readdirSync(tmp)) rmSync(path.join(tmp, d), { recursive: true, force: true });
  for (const e of google.eventsOf(CAL_EMAIL)) if (e.status !== "cancelled") google.deleteEvent(CAL_EMAIL, e.id);
  google.clearRules(); calMeetings.clearCalendarMeetingsCache(); held.length = 0;
  return { ok: true };
});
app.post("/__/auto/booking", async (req: any) => ({ id: await booking(req.body?.startMin ?? -5, "Booked Buyer", req.body.link) }));
app.post("/__/auto/switch/:on", async (req: any) => { await settings.putSettings(WS, USER, { allow_auto_record: req.params.on === "1" }); return { ok: true }; });
app.post("/__/cal/seed", async (req: any) => {
  const b = req.body ?? {};
  const kind = b.kind ?? "invited"; // invited | own | declined | solo | allday | nolink
  const id = b.id ?? `evt${randomUUID().replace(/-/g, "").slice(0, 12).replace(/[w-z]/g, "a")}`;
  const start = new Date(Date.now() + (b.startMin ?? -3) * 60_000).toISOString();
  const end = new Date(Date.now() + (b.endMin ?? 27) * 60_000).toISOString();
  const guest = { email: "priya@acme.com", responseStatus: "accepted" };
  const me = (responseStatus: string) => ({ email: CAL_EMAIL, self: true, responseStatus });
  const attendees = kind === "solo" ? [me("accepted")] : kind === "declined" ? [me("declined"), guest] : [me("accepted"), guest];
  const e = kind === "allday"
    ? google.seedEvent(CAL_EMAIL, { id, start: "2026-11-04", end: "2026-11-05", allDay: true, summary: b.title ?? "All day", attendees })
    : google.seedEvent(CAL_EMAIL, { id, start, end, summary: b.title ?? "Pricing call with Priya", attendees });
  if (kind !== "nolink" && b.link) e.hangoutLink = b.link;
  calMeetings.clearCalendarMeetingsCache();
  return { id };
});
app.post("/__/cal/fail403", async () => { google.failNext("GET /calendars/primary/events", { status: 403, reason: "forbidden" }, 50); calMeetings.clearCalendarMeetingsCache(); return { ok: true }; });
app.post("/__/cal/ok", async () => { google.clearRules(); calMeetings.clearCalendarMeetingsCache(); return { ok: true }; });
app.post("/__/cal/connect/:scopes", async (req: any) => { await connectCalendar(req.params.scopes); calMeetings.clearCalendarMeetingsCache(); return { ok: true }; });
app.post("/__/cal/delete/:id", async (req: any) => { google.deleteEvent(CAL_EMAIL, req.params.id); calMeetings.clearCalendarMeetingsCache(); return { ok: true }; });
app.get("/__/audio-levels", async () => {
  // mean volume (dB) of every chunk still on the server's disk, by channel: proves the recorded audio is not silence
  const out: any[] = [];
  for (const d of readdirSync(tmp)) for (const f of readdirSync(path.join(tmp, d))) {
    let mean: number | null = null;
    const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", path.join(tmp, d, f), "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
    const m = /mean_volume: (-?[\d.]+|-inf) dB/.exec(String(r.stderr ?? ""));
    if (m) mean = m[1] === "-inf" ? -999 : Number(m[1]);
    out.push({ dir: d, file: f, mean });
  }
  return out;
});
app.post("/__/pairing-code", async () => ({ code: (await dev.startPairing({ workspaceId: WS, userId: USER, role: "member" })).code }));
app.post("/__/revoke-all", async () => { await execute(`UPDATE meeting_notes_devices SET revoked_at = NOW(3) WHERE workspace_id = ?`, [WS]); return { ok: true }; });
app.post("/__/fail-chunks/:n", async (req: any) => { chunkFailures = Number(req.params.n); return { ok: true }; });
app.post("/__/run-jobs", async () => { holdJobs = false; const jobs = held.splice(0); for (const j of jobs) if (j.name === queue.MEETING_NOTES_PROCESS_JOB) await runJob(j); return { ran: jobs.length }; });
app.get("/__/audio", async () => {
  const out: any[] = [];
  for (const d of readdirSync(tmp)) for (const f of readdirSync(path.join(tmp, d))) {
    const file = path.join(tmp, d, f);
    let probe: any = null;
    try { probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]).toString()); } catch { /* not decodable */ }
    out.push({ dir: d, file: f, bytes: readFileSync(file).length, codec: probe?.streams?.[0]?.codec_name ?? null, channels: probe?.streams?.[0]?.channels ?? null, durationS: Number(probe?.format?.duration ?? probe?.streams?.[0]?.duration ?? 0), format: probe?.format?.format_name ?? null, head: readFileSync(file).subarray(0, 4).toString("hex"), hasOpusHead: readFileSync(file).includes(Buffer.from("OpusHead")) });
  }
  return out;
});
app.get("/__/state", async () => {
  const recs = await query<any>(`SELECT id, state, step, summary_state, source, booking_id, calendar_event_ref, record_mode, lead_id, has_channels, provider, audio_deleted_at, error_code, expected_chunks, duration_ms FROM meeting_recordings WHERE workspace_id = ? ORDER BY created_at`, [WS]);
  const chunks = await query<any>(`SELECT recording_id, channel, idx, bytes, start_ms, duration_ms FROM meeting_recording_chunks WHERE workspace_id = ? ORDER BY recording_id, channel, idx`, [WS]);
  const segs = await query<any>(`SELECT recording_id, channel, start_ms, text FROM meeting_transcripts WHERE workspace_id = ? ORDER BY recording_id, seq`, [WS]);
  const sums = await query<any>(`SELECT recording_id, title, suggested_outcome FROM meeting_summaries WHERE workspace_id = ?`, [WS]);
  const bookings = await query<any>(`SELECT id, outcome, status FROM bookings WHERE workspace_id = ?`, [WS]);
  const dirs = readdirSync(tmp);
  return { recordings: recs, chunks, segments: segs, summaries: sums, bookings, audioDirs: dirs, whisperCalls: fake.calls.map((c: any) => ({ provider: c.provider, model: c.model, bytes: c.fileBytes })), held: held.length };
});
app.get("/__/log", async () => ({ lines: logLines }));
await app.listen({ port: PORT, host: "127.0.0.1" });
console.log(`harness ready on ${PORT}; audio dir ${tmp}`);
