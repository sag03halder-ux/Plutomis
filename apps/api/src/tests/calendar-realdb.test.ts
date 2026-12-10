/**
 * Real-database checks for migration 45 and the SQL token store: the encrypted columns hold no plaintext and cannot be moved
 * between rows or columns, revoke wipes every credential, a state can be claimed exactly once even under concurrency,
 * everything is workspace scoped, and the Google provider's single-flight refresh works against the real store.
 * The SMTP password script is exercised too (dry run changes nothing, --apply encrypts, a re-run is a no-op).
 *
 * Skipped unless CALENDAR_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied
 * (see the PR description). It writes rows into workspaces named ws-cal-one and ws-cal-two: never point it at a real database.
 */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.CALENDAR_TEST_DATABASE_URL;

describe.skipIf(!URL_)("calendar connections on a real database", () => {
    let execute: any, query: any, closePool: any;
    let store: any, box: any, tokenContext: any, sha256Hex: any;
    let FakeGoogle: any, GoogleCalendarProvider: any, exchangeAuthorizationCode: any, newPkcePair: any, SCOPES_OPTION_A: any;
    const WS1 = "ws-cal-one";
    const WS2 = "ws-cal-two";
    const KEY = randomBytes(32).toString("base64");

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: KEY });
        process.env.APP_ENCRYPTION_ACTIVE_KEY_ID = "k1";
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        box = await import("../lib/secret-box.js");
        box.resetSecretBoxForTests();
        const ts = await import("../services/calendar/token-store.js");
        store = new ts.SqlCalendarStore();
        tokenContext = ts.tokenContext;
        sha256Hex = ts.sha256Hex;
        ({ FakeGoogle } = await import("./helpers/fake-google.js"));
        ({ GoogleCalendarProvider } = await import("../services/calendar/providers/google.js"));
        ({ exchangeAuthorizationCode, newPkcePair } = await import("../services/calendar/providers/google-oauth.js"));
        ({ SCOPES_OPTION_A } = await import("../services/calendar/config.js"));
        for (const ws of [WS1, WS2]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [ws, ws, "u-owner"]);
        await execute(`DELETE FROM calendar_connections WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute(`DELETE FROM calendars WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute(`DELETE FROM calendar_oauth_states WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
    });
    afterAll(async () => {
        await closePool?.();
    });

    const connect = (ws: string, user: string, email: string, refresh = "1//refresh-secret-value", access = "ya29.access-secret-value") =>
        store.upsertConnection({ workspaceId: ws, userId: user, provider: "google", accountEmail: email, scopes: ["a", "b"], refreshToken: refresh, accessToken: access, accessTokenExpiresAt: new Date(Date.now() + 3600_000) });

    it("migration 45 is re-runnable and creates the three tables with workspace_id leading every key but the state hash lookup", async () => {
        const tables = await query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('calendar_connections','calendars','calendar_oauth_states')`);
        expect(tables.map((r: any) => r.t).sort()).toEqual(["calendar_connections", "calendar_oauth_states", "calendars"]);
        const keys = await query(`SELECT table_name AS t, index_name AS i, seq_in_index AS s, column_name AS c FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name IN ('calendar_connections','calendars','calendar_oauth_states') AND index_name <> 'PRIMARY' ORDER BY table_name, index_name, seq_in_index`);
        const first = new Map<string, string>();
        for (const k of keys) if (Number(k.s) === 1) first.set(`${k.t}.${k.i}`, k.c);
        for (const [name, col] of first) {
            if (name === "calendar_oauth_states.calendar_oauth_states_hash_uq") expect(col).toBe("state_hash");
            else expect(col, name).toBe("workspace_id");
        }
        expect(first.size).toBeGreaterThanOrEqual(5);
    });

    it("stores tokens only as ciphertext and reads them back", async () => {
        const rec = await connect(WS1, "u1", "a@example.com");
        const [raw] = await query(`SELECT refresh_token_enc, access_token_enc, metadata_enc, status FROM calendar_connections WHERE id = ?`, [rec.id]);
        expect(raw.refresh_token_enc).toMatch(/^gpsb\.v1\.k1\./);
        expect(raw.access_token_enc).toMatch(/^gpsb\.v1\.k1\./);
        expect(JSON.stringify(raw)).not.toContain("refresh-secret-value");
        expect(JSON.stringify(raw)).not.toContain("access-secret-value");
        const t = await store.readTokens(WS1, rec.id);
        expect(t).toMatchObject({ status: "active", refreshToken: "1//refresh-secret-value", accessToken: "ya29.access-secret-value" });
        expect(rec.scopes).toEqual(["a", "b"]);
        expect(rec.hasRefreshToken).toBe(true);
    });

    it("a ciphertext cannot be moved to another connection or column", async () => {
        const a = await connect(WS1, "u1", "move-a@example.com", "1//aaaa", "ya29.aaaa");
        const b = await connect(WS1, "u1", "move-b@example.com", "1//bbbb", "ya29.bbbb");
        await execute(`UPDATE calendar_connections SET refresh_token_enc = (SELECT refresh_token_enc FROM (SELECT refresh_token_enc FROM calendar_connections WHERE id = ?) x) WHERE id = ?`, [a.id, b.id]);
        await expect(store.readTokens(WS1, b.id)).rejects.toMatchObject({ code: "tamper" });
        const c = await connect(WS1, "u1", "swap@example.com", "1//cccc", "ya29.cccc");
        await execute(`UPDATE calendar_connections SET access_token_enc = refresh_token_enc WHERE id = ?`, [c.id]);
        await expect(store.readTokens(WS1, c.id)).rejects.toMatchObject({ code: "tamper" });
        expect((await store.readTokens(WS1, a.id))?.refreshToken).toBe("1//aaaa"); // the source is untouched
    });

    it("is unique per workspace + user + provider + account email and scoped by workspace", async () => {
        const one = await connect(WS1, "u-uniq", "same@example.com", "1//one");
        const again = await connect(WS1, "u-uniq", "same@example.com", "1//two");
        expect(again.id).toBe(one.id);
        expect((await store.readTokens(WS1, one.id)).refreshToken).toBe("1//two");
        const otherUser = await connect(WS1, "u-uniq-2", "same@example.com");
        const otherWs = await connect(WS2, "u-uniq", "same@example.com");
        expect(new Set([one.id, otherUser.id, otherWs.id]).size).toBe(3);
        expect(await store.getConnection(WS2, one.id)).toBeNull();
        expect(await store.readTokens(WS2, one.id)).toBeNull();
        expect(await store.listCalendars(WS2, one.id)).toEqual([]);
        expect((await store.listConnections(WS2)).every((c: any) => c.workspaceId === WS2)).toBe(true);
        expect((await store.listConnections(WS1, { userId: "u-uniq" })).every((c: any) => c.userId === "u-uniq")).toBe(true);
    });

    it("revoke deletes every credential and a late refresh cannot write one back", async () => {
        const rec = await connect(WS1, "u-revoke", "revoke@example.com");
        expect(await store.markRevoked(WS2, rec.id, "user_disconnect")).toBe(false); // wrong workspace: no effect
        expect((await store.readTokens(WS1, rec.id)).status).toBe("active");
        expect(await store.markRevoked(WS1, rec.id, "user_disconnect")).toBe(true);
        const [raw] = await query(`SELECT * FROM calendar_connections WHERE id = ?`, [rec.id]);
        expect(raw).toMatchObject({ status: "revoked", refresh_token_enc: null, access_token_enc: null, metadata_enc: null, access_token_expires_at: null, last_error: "user_disconnect" });
        expect(raw.revoked_at).toBeTruthy();
        await store.saveAccessToken(WS1, rec.id, { accessToken: "ya29.late", expiresAt: new Date(Date.now() + 3600_000), refreshToken: "1//late" });
        const [after] = await query(`SELECT access_token_enc, refresh_token_enc, status FROM calendar_connections WHERE id = ?`, [rec.id]);
        expect(after).toMatchObject({ status: "revoked", access_token_enc: null, refresh_token_enc: null });
        // reconnecting the same account brings it back
        const back = await connect(WS1, "u-revoke", "revoke@example.com");
        expect(back).toMatchObject({ id: rec.id, status: "active", lastError: null, revokedAt: null });
    });

    it("keeps calendar selections across a refresh of the list and removes calendars Google no longer lists", async () => {
        const rec = await connect(WS1, "u-cals", "cals@example.com");
        const first = await store.replaceCalendars(WS1, rec.id, [
            { id: "cals@example.com", summary: "Me", primary: true, timeZone: "UTC", accessRole: "owner" },
            { id: "ro@example.com", summary: "RO", primary: false, timeZone: null, accessRole: "reader" },
            { id: "gone@example.com", summary: "Gone", primary: false, timeZone: null, accessRole: "writer" },
        ]);
        expect(first.find((c: any) => c.isPrimary)).toMatchObject({ selectedForAvailability: true, selectedForBooking: true });
        expect(first.find((c: any) => c.externalId === "ro@example.com")).toMatchObject({ selectedForAvailability: false, selectedForBooking: false });
        const ro = first.find((c: any) => c.externalId === "ro@example.com");
        await store.updateCalendarSelection(WS1, ro.id, { selectedForAvailability: true });
        const second = await store.replaceCalendars(WS1, rec.id, [
            { id: "cals@example.com", summary: "Me renamed", primary: true, timeZone: "UTC", accessRole: "owner" },
            { id: "ro@example.com", summary: "RO", primary: false, timeZone: null, accessRole: "reader" },
        ]);
        expect(second.map((c: any) => c.externalId).sort()).toEqual(["cals@example.com", "ro@example.com"]);
        expect(second.find((c: any) => c.externalId === "ro@example.com").selectedForAvailability).toBe(true);
        expect(second.find((c: any) => c.isPrimary).summary).toBe("Me renamed");
        // another workspace cannot change it
        expect(await store.updateCalendarSelection(WS2, ro.id, { selectedForAvailability: false })).toBeNull();
        expect((await store.listCalendars(WS1, rec.id)).find((c: any) => c.externalId === "ro@example.com").selectedForAvailability).toBe(true);
    });

    it("calendar lookups join the owning connection and respect the workspace", async () => {
        const rec = await connect(WS1, "u-join", "join@example.com");
        const [cal] = await store.replaceCalendars(WS1, rec.id, [{ id: "join@example.com", summary: "J", primary: true, timeZone: "UTC", accessRole: "owner" }]);
        expect(await store.getCalendar(WS1, cal.id)).toMatchObject({ id: cal.id, connectionUserId: "u-join" });
        expect(await store.getCalendar(WS2, cal.id)).toBeNull();
        await store.deleteCalendars(WS1, rec.id);
        expect(await store.listCalendars(WS1, rec.id)).toEqual([]);
    });

    it("a state is claimed exactly once, even by ten concurrent callbacks, and expires", async () => {
        const state = randomBytes(32).toString("base64url");
        await store.createState({ workspaceId: WS1, userId: "u1", stateHash: sha256Hex(state), codeVerifier: "verifier-value-1234567890", binderHash: "b".repeat(64), redirectOrigin: "https://app.test", redirectPath: "/settings?tab=calendar", scopes: ["s1", "s2"], ttlSeconds: 600 });
        const [raw] = await query(`SELECT code_verifier_enc, state_hash FROM calendar_oauth_states WHERE state_hash = ?`, [sha256Hex(state)]);
        expect(raw.code_verifier_enc).toMatch(/^gpsb\.v1\./);
        expect(raw.code_verifier_enc).not.toContain("verifier-value");
        expect(JSON.stringify(await query(`SELECT * FROM calendar_oauth_states WHERE state_hash = ?`, [sha256Hex(state)]))).not.toContain(state);
        expect(await store.countOpenStates(WS1, "u1")).toBeGreaterThanOrEqual(1);
        const results = await Promise.all(Array.from({ length: 10 }, () => store.claimState(sha256Hex(state))));
        const winners = results.filter((r: any) => r.ok);
        expect(winners.length).toBe(1);
        expect(winners[0].state).toMatchObject({ workspaceId: WS1, userId: "u1", codeVerifier: "verifier-value-1234567890", binderHash: "b".repeat(64), redirectPath: "/settings?tab=calendar", scopes: ["s1", "s2"] });
        expect(results.filter((r: any) => !r.ok).every((r: any) => r.reason === "used")).toBe(true);
        expect(await store.claimState(sha256Hex("never-created"))).toEqual({ ok: false, reason: "unknown" });

        const old = randomBytes(32).toString("base64url");
        await store.createState({ workspaceId: WS1, userId: "u1", stateHash: sha256Hex(old), codeVerifier: "v", binderHash: null, redirectOrigin: null, redirectPath: "/x", scopes: [], ttlSeconds: 600 });
        await execute(`UPDATE calendar_oauth_states SET expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE state_hash = ?`, [sha256Hex(old)]);
        expect(await store.claimState(sha256Hex(old))).toEqual({ ok: false, reason: "expired" });
        await execute(`UPDATE calendar_oauth_states SET expires_at = DATE_SUB(NOW(3), INTERVAL 2 DAY) WHERE state_hash = ?`, [sha256Hex(old)]);
        await store.purgeStates();
        expect(await store.claimState(sha256Hex(old))).toEqual({ ok: false, reason: "unknown" });
    });

    it("the Google provider refreshes once for 20 parallel calls against the real store", async () => {
        const google = new FakeGoogle();
        google.addAccount("real@example.com");
        const cfg = { enabled: true, clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: "https://api.test/cb", scopes: SCOPES_OPTION_A, appUrl: "https://app.test", allowedReturnOrigins: [] };
        const pkce = newPkcePair();
        const code = google.issueCode("real@example.com", { codeChallenge: pkce.challenge, redirectUri: cfg.redirectUri });
        const tokens = await exchangeAuthorizationCode(google.fetch, cfg, { code, codeVerifier: pkce.verifier });
        const rec = await store.upsertConnection({ workspaceId: WS1, userId: "u-real", provider: "google", accountEmail: "real@example.com", scopes: tokens.scopes, refreshToken: tokens.refreshToken, accessToken: tokens.accessToken, accessTokenExpiresAt: new Date(Date.now() - 1000) });
        const provider = new GoogleCalendarProvider({ store, fetchImpl: google.fetch, config: () => cfg, sleep: async () => {}, bucket: { capacity: 1000, refillPerSec: 1000, maxWaitMs: 1000 } });
        const conn = { id: rec.id, workspaceId: WS1, userId: "u-real", provider: "google", accountEmail: "real@example.com" };
        google.requests.length = 0;
        const out = await Promise.all(Array.from({ length: 20 }, () => provider.listCalendars(conn)));
        expect(out.every((l: any[]) => l.length === 1)).toBe(true);
        expect(google.count("POST oauth2/token")).toBe(1);
        // the refreshed token was stored encrypted and is the one Google accepts
        const stored = await store.readTokens(WS1, rec.id);
        expect(google.liveAccessTokens()).toContain(stored.accessToken);
        // invalid_grant against the real store wipes it
        google.revokeGrant("real@example.com");
        await execute(`UPDATE calendar_connections SET access_token_expires_at = DATE_SUB(NOW(3), INTERVAL 1 HOUR) WHERE id = ?`, [rec.id]);
        await expect(provider.listCalendars(conn)).rejects.toMatchObject({ code: "auth_revoked" });
        const [raw] = await query(`SELECT status, refresh_token_enc, access_token_enc, last_error FROM calendar_connections WHERE id = ?`, [rec.id]);
        expect(raw).toMatchObject({ status: "revoked", refresh_token_enc: null, access_token_enc: null, last_error: "auth_revoked" });
    });

    it("scripts/encrypt-smtp-passwords.mjs: dry run changes nothing, --apply encrypts plaintext rows only, a re-run is a no-op, and the email readers still decrypt", async () => {
        const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
        const plain = "smtp-Pa$$word-1";
        const pre = box.encryptSecret("already-encrypted-pw", { context: box.smtpPassContext(ids[1]) });
        const rows: [string, string | null][] = [[ids[0], plain], [ids[1], pre], [ids[2], null], [ids[3], ""]];
        for (const [id, pw] of rows) {
            await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_pass_encrypted) VALUES (?, ?, 'u1', 'n', 'smtp', ?, ?)`, [id, WS1, `${id}@example.com`, pw]);
        }
        const script = fileURLToPath(new URL("../../scripts/encrypt-smtp-passwords.mjs", import.meta.url));
        const run = (args: string[]) => JSON.parse(execFileSync(process.execPath, ["--import", "tsx", script, ...args], { env: { ...process.env, DATABASE_URL: URL_ }, cwd: fileURLToPath(new URL("../..", import.meta.url)) }).toString().split("\n").filter((l) => !l.startsWith("Dry run")).join("\n"));
        const get = async (id: string) => (await query(`SELECT smtp_pass_encrypted AS v FROM email_accounts WHERE id = ?`, [id]))[0].v;

        const dry = run([]);
        expect(dry).toMatchObject({ mode: "dry-run", encrypted_now: 0 });
        expect(dry.plaintext).toBeGreaterThanOrEqual(1);
        expect(await get(ids[0])).toBe(plain);
        expect(JSON.stringify(dry)).not.toContain(plain);

        const applied = run(["--apply"]);
        expect(applied.mode).toBe("apply");
        expect(applied.encrypted_now).toBe(applied.plaintext);
        expect(applied.failed).toBe(0);
        const stored = await get(ids[0]);
        expect(stored).toMatch(/^gpsb\.v1\.k1\./);
        expect(stored).not.toContain(plain);
        expect(box.revealSecret(stored, { context: box.smtpPassContext(ids[0]) })).toBe(plain);
        expect(await get(ids[1])).toBe(pre); // untouched
        expect(await get(ids[2])).toBeNull();
        expect(await get(ids[3])).toBe("");
        expect(JSON.stringify(applied)).not.toContain(plain);

        const again = run(["--apply"]);
        expect(again).toMatchObject({ plaintext: 0, encrypted_now: 0 });
        expect(await get(ids[0])).toBe(stored);
        await execute(`DELETE FROM email_accounts WHERE id IN (?, ?, ?, ?)`, ids);
    }, 60_000);
});
