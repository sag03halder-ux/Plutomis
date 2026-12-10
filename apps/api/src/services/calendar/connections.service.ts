/**
 * Calendar connections: the OAuth start and callback, listing, disconnecting, calendar selection and the connection test.
 * Routes (routes/calendar/index.ts) only validate input and map CalendarError; the rules live here.
 *
 * Authorisation: every lookup carries the workspace from the verified request. A connection or calendar that does not
 * exist in the workspace, or belongs to someone else where only the owner may act, is the same 404. Viewers are read-only.
 *
 * The OAuth callback is reached by Google redirecting the browser, so it is not behind the session middleware. Its only
 * credential is `state`: 256 random bits that exist in the database only as a SHA-256 hash, valid for 10 minutes, claimed
 * with one atomic UPDATE (single use, even for concurrent replays). On top of that: a browser-binding cookie set when the
 * flow started must come back with the callback (defeats login CSRF, where an attacker feeds a victim the attacker's
 * authorisation URL), the starting user must still have access to the workspace, the PKCE verifier proves the code exchange
 * is ours, and the return target is a path on an allow-listed origin (never a URL taken from the request).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";
import { canEncryptSecrets, redactSecrets } from "../../lib/secret-box.js";
import { calendarUnavailableReason, getCalendarConfig, missingRequiredScopes, originOf, supportsAvailability } from "./config.js";
import type { CalendarConfig } from "./config.js";
import { getCalendarProvider, ProviderError } from "./provider.js";
import { getCalendarStore, sha256Hex } from "./token-store.js";
import type { CalendarRecord, ConnectionRecord } from "./token-store.js";
import { buildAuthorizationUrl, defaultFetch, exchangeAuthorizationCode, GoogleGrantError, newPkcePair, revokeGoogleToken } from "./providers/google-oauth.js";
import type { FetchLike } from "./providers/google-oauth.js";
import { listCalendarsWithToken } from "./providers/google.js";
import { getSyncHooks } from "./sync/hooks.js";
import type { CalendarSyncView } from "./sync/hooks.js";

export class CalendarError extends Error {
    status: number;
    code: string;
    violations?: { field: string; message: string }[];
    constructor(status: number, code: string, message: string, violations?: { field: string; message: string }[]) {
        super(message);
        this.name = "CalendarError";
        this.status = status;
        this.code = code;
        this.violations = violations;
    }
}

export interface CalendarCtx {
    workspaceId: string;
    userId: string;
    role: string;
    log?: { warn?: (...a: any[]) => void; info?: (...a: any[]) => void; error?: (...a: any[]) => void };
}

export const STATE_TTL_SECONDS = 600;
export const MAX_OPEN_STATES_PER_USER = 10;
export const DEFAULT_RETURN_PATH = "/settings?tab=calendar";
export const BINDER_COOKIE = "gp_cal_oauth";

const isAdminRole = (role: string) => role === "owner" || role === "admin";

/** Throws 503 with a clear message unless the connector is enabled, configured and able to encrypt tokens. */
export function assertCalendarAvailable(cfg: CalendarConfig = getCalendarConfig()): void {
    const why = calendarUnavailableReason(cfg);
    if (why) throw new CalendarError(503, why.code, why.message);
}

function assertCanWrite(ctx: CalendarCtx) {
    if (ctx.role === "viewer") throw new CalendarError(403, "read_only", "Viewers cannot change calendar connections");
}

const notFound = () => new CalendarError(404, "not_found", "Not found");

/** A path on our own origin: starts with one slash, no scheme, no backslash, no control characters. */
export function safeReturnPath(input: unknown): string {
    if (typeof input !== "string" || input.length === 0 || input.length > 200) return DEFAULT_RETURN_PATH;
    if (!input.startsWith("/") || input.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(input)) return DEFAULT_RETURN_PATH;
    try {
        const u = new URL(input, "https://app.invalid");
        if (u.origin !== "https://app.invalid") return DEFAULT_RETURN_PATH;
    } catch {
        return DEFAULT_RETURN_PATH;
    }
    return input;
}

/** The request's Origin when it is one of ours, else null (the callback then returns to APP_URL). */
export function allowedReturnOrigin(requestOrigin: string | null | undefined, cfg: CalendarConfig): string | null {
    const origin = requestOrigin ? originOf(requestOrigin) : null;
    return origin && cfg.allowedReturnOrigins.includes(origin) ? origin : null;
}

function withFlag(base: string, path: string, flag: Record<string, string>): string {
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(flag)) url.searchParams.set(k, v);
    return url.toString();
}

// ── OAuth ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StartInput {
    returnTo?: string | null;
    requestOrigin?: string | null;
}

/** Creates the authorisation URL. Returns the URL and the binder value the route puts in a cookie. */
export async function startGoogleAuth(ctx: CalendarCtx, input: StartInput): Promise<{ url: string; binder: string; expiresInSeconds: number }> {
    assertCanWrite(ctx);
    const cfg = getCalendarConfig();
    assertCalendarAvailable(cfg);
    if (!canEncryptSecrets()) throw new CalendarError(503, "encryption_unavailable", "Token encryption is not configured on this server (APP_ENCRYPTION_KEYS), so calendars cannot be connected.");
    const store = getCalendarStore();
    await store.purgeStates().catch(() => {});
    if ((await store.countOpenStates(ctx.workspaceId, ctx.userId)) >= MAX_OPEN_STATES_PER_USER) {
        throw new CalendarError(429, "too_many_attempts", "Too many connection attempts in a short time. Wait a few minutes and try again.");
    }
    const state = randomBytes(32).toString("base64url");
    const binder = randomBytes(24).toString("base64url");
    const pkce = newPkcePair();
    await store.createState({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        stateHash: sha256Hex(state),
        codeVerifier: pkce.verifier,
        binderHash: sha256Hex(binder),
        redirectOrigin: allowedReturnOrigin(input.requestOrigin, cfg),
        redirectPath: safeReturnPath(input.returnTo),
        scopes: cfg.scopes,
        ttlSeconds: STATE_TTL_SECONDS,
    });
    return { url: buildAuthorizationUrl(cfg, { state, codeChallenge: pkce.challenge }), binder, expiresInSeconds: STATE_TTL_SECONDS };
}

export type CallbackFailure =
    | "disabled" | "invalid_state" | "state_used" | "state_expired" | "browser_mismatch" | "access_denied" | "no_access" | "exchange_failed"
    | "no_refresh_token" | "missing_scopes" | "no_primary_calendar" | "google_error" | "server_error" | "exchange_failed" | "google_unreachable";

export interface CallbackInput {
    code?: string | null;
    state?: string | null;
    error?: string | null;
    binder?: string | null;
}

export interface CallbackDeps {
    fetchImpl?: FetchLike;
    log?: CalendarCtx["log"];
}

const constantTimeEqual = (a: string, b: string) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Completes the flow. Always returns where to send the browser; failures become `?calendar=error&reason=<code>`, successes
 * `?calendar=connected`. The reason codes carry no detail an attacker could use.
 */
export async function completeGoogleCallback(input: CallbackInput, deps: CallbackDeps = {}): Promise<{ redirectUrl: string; ok: boolean; reason?: CallbackFailure }> {
    const cfg = getCalendarConfig();
    const fetchImpl = deps.fetchImpl ?? defaultFetch;
    const log = deps.log;
    const fail = (reason: CallbackFailure, origin?: string | null, path?: string) => ({
        ok: false as const,
        reason,
        redirectUrl: withFlag(origin || cfg.appUrl, path || DEFAULT_RETURN_PATH, { calendar: "error", reason }),
    });
    try {
        if (calendarUnavailableReason(cfg)) return fail("disabled");
        const state = typeof input.state === "string" ? input.state : "";
        if (state.length < 20 || state.length > 200) return fail("invalid_state");
        const store = getCalendarStore();
        // Claim first. A replayed, expired or foreign state is burned or unknown, and nothing below runs.
        const claim = await store.claimState(sha256Hex(state));
        if (!claim.ok) return fail(claim.reason === "unknown" ? "invalid_state" : claim.reason === "used" ? "state_used" : "state_expired");
        const st = claim.state;
        const origin = st.redirectOrigin && cfg.allowedReturnOrigins.includes(st.redirectOrigin) ? st.redirectOrigin : cfg.appUrl;
        const path = safeReturnPath(st.redirectPath);

        if (st.binderHash && !(typeof input.binder === "string" && constantTimeEqual(sha256Hex(input.binder), st.binderHash))) {
            log?.warn?.({ workspaceId: st.workspaceId }, "[CALENDAR] OAuth callback without the matching browser binding; rejected");
            return fail("browser_mismatch", origin, path);
        }
        if (input.error) return fail(input.error === "access_denied" ? "access_denied" : "google_error", origin, path);
        if (typeof input.code !== "string" || input.code.length < 4 || input.code.length > 2048) return fail("invalid_state", origin, path);
        // the person who started it must still be allowed into the workspace
        if (!(await resolveWorkspaceAccess(st.userId, st.workspaceId))) return fail("no_access", origin, path);

        let tokens;
        try {
            tokens = await exchangeAuthorizationCode(fetchImpl, cfg, { code: input.code, codeVerifier: st.codeVerifier });
        } catch (err) {
            // always log why, never the secrets: Google's error name for a refused grant, or the network cause for an unreachable endpoint
            log?.warn?.(
                { err: redactSecrets(err), google_error: err instanceof GoogleGrantError ? "invalid_grant" : undefined, network_cause: (err as any)?.detail || undefined },
                "[CALENDAR] OAuth code exchange failed",
            );
            return fail(err instanceof ProviderError && err.code === "transient" ? "google_unreachable" : "exchange_failed", origin, path);
        }
        if (!tokens.refreshToken) return fail("no_refresh_token", origin, path);
        const missing = missingRequiredScopes(tokens.scopes);
        if (missing.length > 0) {
            // The user unticked something we need. Do not keep a grant we cannot use: revoke it and say so.
            await revokeGoogleToken(fetchImpl, tokens.refreshToken);
            return fail("missing_scopes", origin, path);
        }
        let calendars;
        try {
            calendars = await listCalendarsWithToken(fetchImpl, tokens.accessToken);
        } catch (err) {
            // why, without secrets: the network cause when Google never answered, or Google's HTTP status and reason (API disabled, quota...)
            log?.warn?.(
                { err: redactSecrets(err), network_cause: (err as any)?.detail || undefined, google_status: (err as any)?.status || undefined, google_reason: (err as any)?.reason || undefined },
                "[CALENDAR] calendarList failed during connect",
            );
            await revokeGoogleToken(fetchImpl, tokens.refreshToken);
            return fail(err instanceof ProviderError && err.code === "transient" ? "google_unreachable" : "google_error", origin, path);
        }
        const primary = calendars.find((c) => c.primary);
        if (!primary) {
            await revokeGoogleToken(fetchImpl, tokens.refreshToken);
            return fail("no_primary_calendar", origin, path);
        }
        // For Google the id of the primary calendar is the account's email address, so no email scope is needed.
        const accountEmail = primary.id.toLowerCase().slice(0, 255);
        const conn = await store.upsertConnection({
            workspaceId: st.workspaceId,
            userId: st.userId,
            provider: "google",
            accountEmail,
            scopes: tokens.scopes,
            refreshToken: tokens.refreshToken,
            accessToken: tokens.accessToken,
            accessTokenExpiresAt: new Date(Date.now() + tokens.expiresInSeconds * 1000),
        });
        await store.replaceCalendars(st.workspaceId, conn.id, calendars);
        await getSyncHooks().onConnected({ workspaceId: st.workspaceId, connectionId: conn.id }); // start the first sync (never throws)
        log?.info?.({ workspaceId: st.workspaceId, connectionId: conn.id }, "[CALENDAR] Google Calendar connected");
        return { ok: true, redirectUrl: withFlag(origin, path, { calendar: "connected" }) };
    } catch (err) {
        log?.error?.({ err: redactSecrets(err) }, "[CALENDAR] OAuth callback failed");
        return fail("server_error");
    }
}

// ── listing and management ───────────────────────────────────────────────────────────────────────────────────────

export interface ConnectionView {
    id: string;
    provider: string;
    account_email: string;
    status: "active" | "revoked" | "error";
    needs_reconnect: boolean;
    scopes: string[];
    last_error: string | null;
    connected_at: string;
    user_id: string;
    is_mine: boolean;
    calendar_count: number;
    /** Google two-way sync of the selected calendars (stage K3): the worst state wins. "off" = no calendar selected or sync not running. */
    sync_status: SyncStatusView;
    /** the OLDEST last successful sync across the selected calendars, null when none has synced yet */
    last_synced_at: string | null;
    sync_error: string | null;
}

export type SyncStatusView = CalendarSyncView["status"] | "off";

export interface CalendarView {
    id: string;
    external_id: string;
    summary: string;
    time_zone: string | null;
    access_role: string;
    is_primary: boolean;
    selected_for_availability: boolean;
    selected_for_booking: boolean;
    can_create_events: boolean;
    /** false for Google's built-in calendars (holidays, birthdays): free/busy cannot be read for them */
    supports_availability: boolean;
    sync_status: SyncStatusView;
    last_synced_at: string | null;
    sync_error: string | null;
    /** a push-notification channel is live for this calendar */
    watching: boolean;
    /** the owner allows event titles to be stored (default false: only busy time is kept) */
    show_titles: boolean;
}

const calendarView = (c: CalendarRecord, sync?: CalendarSyncView | null): CalendarView => ({
    id: c.id,
    external_id: c.externalId,
    summary: c.summary,
    time_zone: c.timeZone,
    access_role: c.accessRole,
    is_primary: c.isPrimary,
    selected_for_availability: c.selectedForAvailability,
    selected_for_booking: c.selectedForBooking,
    can_create_events: c.accessRole === "owner" || c.accessRole === "writer",
    supports_availability: supportsAvailability(c.externalId),
    sync_status: c.selectedForAvailability && sync ? sync.status : "off",
    last_synced_at: c.selectedForAvailability && sync ? sync.lastSyncedAt : null,
    sync_error: c.selectedForAvailability && sync ? sync.error : null,
    watching: c.selectedForAvailability && sync ? sync.watching : false,
    show_titles: sync?.showTitles ?? false,
});

const SYNC_PRIORITY: SyncStatusView[] = ["needs_reconnect", "error", "no_access", "pending", "syncing", "polling", "ok", "off"];

/** One status for a connection: the worst of its selected calendars (a connection that needs reconnecting says so first). */
function connectionSync(c: ConnectionRecord, cals: CalendarRecord[], views: Map<string, CalendarSyncView> | null): { status: SyncStatusView; last: string | null; error: string | null } {
    if (c.status !== "active") return { status: "needs_reconnect", last: null, error: c.lastError };
    const selected = cals.filter((x) => x.selectedForAvailability);
    if (!views || selected.length === 0) return { status: "off", last: null, error: null };
    const list = selected.map((x) => views.get(x.id)).filter((v): v is CalendarSyncView => !!v);
    if (list.length === 0) return { status: "pending", last: null, error: null };
    const status = [...list].sort((a, b) => SYNC_PRIORITY.indexOf(a.status) - SYNC_PRIORITY.indexOf(b.status))[0].status;
    const times = list.map((v) => v.lastSyncedAt).filter((t): t is string => !!t).sort();
    const bad = list.find((v) => v.status === status && v.error);
    return { status, last: times[0] ?? null, error: bad?.error ?? null };
}

/** Connections the caller may see: their own; owners and admins see every connection of the workspace (never tokens). */
export async function listConnections(ctx: CalendarCtx): Promise<{ connections: ConnectionView[] }> {
    assertCalendarAvailable();
    const store = getCalendarStore();
    const rows = await store.listConnections(ctx.workspaceId, isAdminRole(ctx.role) ? {} : { userId: ctx.userId });
    // A connection the user disconnected themselves is history, not something to show.
    const visible = rows.filter((c) => !(c.status === "revoked" && c.lastError === "user_disconnect"));
    const connections: ConnectionView[] = [];
    for (const c of visible) {
        const cals = await store.listCalendars(ctx.workspaceId, c.id);
        const sync = connectionSync(c, cals, await getSyncHooks().describe({ workspaceId: ctx.workspaceId, connectionId: c.id, selectedCalendarIds: cals.filter((x) => x.selectedForAvailability).map((x) => x.id) }));
        connections.push({
            id: c.id,
            provider: c.provider,
            account_email: c.accountEmail,
            status: c.status,
            needs_reconnect: c.status !== "active",
            scopes: c.scopes,
            last_error: c.lastError,
            connected_at: c.connectedAt.toISOString(),
            user_id: c.userId,
            is_mine: c.userId === ctx.userId,
            calendar_count: cals.length,
            sync_status: sync.status,
            last_synced_at: sync.last,
            sync_error: sync.error,
        });
    }
    return { connections };
}

/** The caller's own connection, or (when `allowAdmin`) any connection of the workspace for owners and admins. */
async function loadConnection(ctx: CalendarCtx, id: string, allowAdmin: boolean): Promise<ConnectionRecord> {
    const conn = await getCalendarStore().getConnection(ctx.workspaceId, id);
    if (!conn) throw notFound();
    if (conn.userId !== ctx.userId && !(allowAdmin && isAdminRole(ctx.role))) throw notFound();
    return conn;
}

export async function listConnectionCalendars(ctx: CalendarCtx, connectionId: string): Promise<{ calendars: CalendarView[] }> {
    assertCalendarAvailable();
    await loadConnection(ctx, connectionId, true);
    const cals = await getCalendarStore().listCalendars(ctx.workspaceId, connectionId);
    const views = await getSyncHooks().describe({ workspaceId: ctx.workspaceId, connectionId, selectedCalendarIds: cals.filter((x) => x.selectedForAvailability).map((x) => x.id) });
    return { calendars: cals.map((c) => calendarView(c, views?.get(c.id))) };
}

export async function updateCalendar(ctx: CalendarCtx, calendarId: string, patch: { selected_for_availability?: boolean; selected_for_booking?: boolean; show_titles?: boolean }): Promise<{ calendar: CalendarView }> {
    assertCalendarAvailable();
    assertCanWrite(ctx);
    const store = getCalendarStore();
    const cal = await store.getCalendar(ctx.workspaceId, calendarId);
    if (!cal || cal.connectionUserId !== ctx.userId) throw notFound();
    if (patch.selected_for_availability === true && !supportsAvailability(cal.externalId)) {
        throw new CalendarError(400, "invalid_request", "selected_for_availability: Google does not share free/busy for this kind of calendar (holidays, birthdays, week numbers)", [
            { field: "selected_for_availability", message: "Google does not share free/busy for this kind of calendar" },
        ]);
    }
    if (patch.selected_for_booking === true && cal.accessRole !== "owner" && cal.accessRole !== "writer") {
        throw new CalendarError(400, "invalid_request", "selected_for_booking: meetings can only be created on a calendar you own or can edit", [
            { field: "selected_for_booking", message: "meetings can only be created on a calendar you own or can edit" },
        ]);
    }
    const hooks = getSyncHooks();
    if (patch.show_titles !== undefined) {
        if (!hooks.available) throw new CalendarError(503, "calendar_sync_unavailable", "Calendar sync is not running on this server, so titles cannot be changed.");
        if (patch.show_titles && cal.accessRole !== "owner" && cal.accessRole !== "writer") {
            throw new CalendarError(400, "invalid_request", "show_titles: titles can only be stored for a calendar you own or can edit", [{ field: "show_titles", message: "titles can only be stored for a calendar you own or can edit" }]);
        }
    }
    const updated = await store.updateCalendarSelection(ctx.workspaceId, calendarId, {
        selectedForAvailability: patch.selected_for_availability,
        selectedForBooking: patch.selected_for_booking,
    });
    if (!updated) throw notFound();
    if (patch.selected_for_availability !== undefined && patch.selected_for_availability !== cal.selectedForAvailability) {
        await hooks.onSelectionChanged({ workspaceId: ctx.workspaceId, calendarId, selected: patch.selected_for_availability });
    }
    if (patch.show_titles !== undefined) await hooks.setShowTitles({ workspaceId: ctx.workspaceId, calendarId, showTitles: patch.show_titles });
    const views = await hooks.describe({ workspaceId: ctx.workspaceId, connectionId: updated.connectionId, selectedCalendarIds: updated.selectedForAvailability ? [updated.id] : [] });
    return { calendar: calendarView(updated, views?.get(updated.id)) };
}

/** "Sync now": asks for a sync of the connection's selected calendars. Only the owner of the connection. */
export async function requestConnectionSync(ctx: CalendarCtx, id: string): Promise<{ requested: number; needs_reconnect: boolean }> {
    assertCalendarAvailable();
    assertCanWrite(ctx);
    const conn = await loadConnection(ctx, id, false);
    if (conn.status !== "active") return { requested: 0, needs_reconnect: true };
    return { requested: await getSyncHooks().syncNow({ workspaceId: ctx.workspaceId, connectionId: id }), needs_reconnect: false };
}

/**
 * Disconnect: revoke at Google (best effort, a failure does not stop the disconnect), then delete every token and the
 * calendar list and mark the connection revoked. Owners and admins may disconnect a teammate's connection.
 */
export async function disconnectConnection(ctx: CalendarCtx, id: string, deps: { fetchImpl?: FetchLike } = {}): Promise<{ id: string; status: "revoked"; google_revoked: boolean }> {
    assertCalendarAvailable();
    assertCanWrite(ctx);
    const conn = await loadConnection(ctx, id, true);
    const store = getCalendarStore();
    let googleRevoked = false;
    // Push channels are stopped while the token still works; after the revoke Google would refuse the stop.
    await getSyncHooks().beforeDisconnect({ workspaceId: ctx.workspaceId, connectionId: id });
    if (conn.status === "active" && conn.provider === "google") {
        try {
            const tokens = await store.readTokens(ctx.workspaceId, id);
            const token = tokens?.refreshToken ?? tokens?.accessToken;
            if (token) {
                googleRevoked = await revokeGoogleToken(deps.fetchImpl ?? defaultFetch, token);
                // one more try: a single failed call (network blip) must not leave the grant listed in the user's Google account
                if (!googleRevoked) googleRevoked = await revokeGoogleToken(deps.fetchImpl ?? defaultFetch, token);
                if (!googleRevoked) ctx.log?.warn?.({ connectionId: id }, "[CALENDAR] Google did not confirm the revoke during disconnect");
            }
        } catch (err) {
            ctx.log?.warn?.({ err: redactSecrets(err) }, "[CALENDAR] Could not revoke at Google during disconnect");
        }
    }
    await store.markRevoked(ctx.workspaceId, id, "user_disconnect");
    await store.deleteCalendars(ctx.workspaceId, id);
    await getSyncHooks().afterDisconnect({ workspaceId: ctx.workspaceId, connectionId: id }); // channels, mirror and sync state of this connection
    return { id, status: "revoked", google_revoked: googleRevoked };
}

export interface TestResult {
    ok: boolean;
    calendars_checked?: number;
    busy_blocks?: number;
    window?: { from: string; to: string };
    took_ms?: number;
    error?: { code: string; message: string };
    needs_reconnect?: boolean;
}

/** Free/busy for the next 24 hours on the calendars used for availability (the primary one when none is selected). */
export async function testConnection(ctx: CalendarCtx, id: string): Promise<TestResult> {
    assertCalendarAvailable();
    assertCanWrite(ctx);
    const conn = await loadConnection(ctx, id, false);
    if (conn.status !== "active") {
        return { ok: false, needs_reconnect: true, error: { code: "auth_revoked", message: "This connection needs to be reconnected." } };
    }
    const store = getCalendarStore();
    const cals = await store.listCalendars(ctx.workspaceId, id);
    let chosen = cals.filter((c) => c.selectedForAvailability && supportsAvailability(c.externalId));
    if (chosen.length === 0) chosen = cals.filter((c) => c.isPrimary);
    if (chosen.length === 0) return { ok: false, error: { code: "no_calendars", message: "No calendar is selected for availability." } };
    const from = new Date();
    const to = new Date(from.getTime() + 24 * 3600 * 1000);
    const started = Date.now();
    try {
        const provider = getCalendarProvider(conn.provider);
        const busy = await provider.freeBusy(
            { id: conn.id, workspaceId: conn.workspaceId, userId: conn.userId, provider: conn.provider, accountEmail: conn.accountEmail },
            { calendarIds: chosen.map((c) => c.externalId), timeMin: from.toISOString(), timeMax: to.toISOString() },
        );
        return {
            ok: true,
            calendars_checked: chosen.length,
            busy_blocks: Object.values(busy).reduce((n, list) => n + list.length, 0),
            window: { from: from.toISOString(), to: to.toISOString() },
            took_ms: Date.now() - started,
        };
    } catch (err) {
        if (err instanceof ProviderError) {
            let message = err.message;
            if (err.code === "not_found" && chosen.length > 1) {
                // say which calendar Google cannot read, so the person knows what to untick
                const bad: string[] = [];
                for (const c of chosen) {
                    try {
                        await getCalendarProvider(conn.provider).freeBusy(
                            { id: conn.id, workspaceId: conn.workspaceId, userId: conn.userId, provider: conn.provider, accountEmail: conn.accountEmail },
                            { calendarIds: [c.externalId], timeMin: from.toISOString(), timeMax: to.toISOString() },
                        );
                    } catch {
                        bad.push(c.summary);
                    }
                }
                if (bad.length > 0) message = `Google cannot share free/busy for: ${bad.join(", ")}. Switch off "Use to check availability" for it.`;
            }
            return { ok: false, needs_reconnect: err.code === "auth_revoked", error: { code: err.code, message } };
        }
        ctx.log?.error?.({ err: redactSecrets(err) }, "[CALENDAR] Connection test failed unexpectedly");
        return { ok: false, error: { code: "unknown", message: "The test could not be completed." } };
    }
}
