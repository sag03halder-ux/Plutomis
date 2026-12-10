/**
 * An in-memory CalendarStore with the same semantics as SqlCalendarStore (single-use states, wiped tokens on revoke,
 * natural-key upsert, workspace-scoped lookups), for provider and route tests. The SQL implementation is verified against
 * a real MariaDB in calendar-realdb.test.ts. `rows` is exposed so tests can assert what is (not) stored.
 */
import { randomUUID } from "node:crypto";
import type {
    CalendarRecord, CalendarStore, ClaimResult, ConnectionRecord, OAuthStateInput, OAuthStateRecord, RevokeReason, TokenSet, UpsertConnectionInput,
} from "../../services/calendar/token-store.js";
import type { ProviderCalendar } from "../../services/calendar/provider.js";

interface ConnRow extends ConnectionRecord {
    refreshToken: string | null;
    accessToken: string | null;
}
interface StateRow extends OAuthStateRecord {
    stateHash: string;
    expiresAt: number;
    usedAt: number | null;
}

export class MemoryCalendarStore implements CalendarStore {
    rows = new Map<string, ConnRow>();
    calendars = new Map<string, CalendarRecord>();
    states = new Map<string, StateRow>();
    now: () => number = () => Date.now();

    private toRecord(r: ConnRow): ConnectionRecord {
        const { refreshToken, accessToken, ...rest } = r;
        return { ...rest, hasRefreshToken: Boolean(refreshToken) };
    }

    async upsertConnection(input: UpsertConnectionInput): Promise<ConnectionRecord> {
        const found = [...this.rows.values()].find((r) => r.workspaceId === input.workspaceId && r.userId === input.userId && r.provider === input.provider && r.accountEmail === input.accountEmail);
        const row: ConnRow = {
            id: found?.id ?? randomUUID(),
            workspaceId: input.workspaceId,
            userId: input.userId,
            provider: input.provider,
            accountEmail: input.accountEmail,
            scopes: input.scopes,
            status: "active",
            lastError: null,
            lastErrorAt: null,
            connectedAt: new Date(this.now()),
            revokedAt: null,
            accessTokenExpiresAt: input.accessTokenExpiresAt,
            hasRefreshToken: true,
            refreshToken: input.refreshToken,
            accessToken: input.accessToken,
        };
        this.rows.set(row.id, row);
        return this.toRecord(row);
    }

    async getConnection(workspaceId: string, id: string) {
        const r = this.rows.get(id);
        return r && r.workspaceId === workspaceId ? this.toRecord(r) : null;
    }

    async listConnections(workspaceId: string, filter: { userId?: string } = {}) {
        return [...this.rows.values()].filter((r) => r.workspaceId === workspaceId && (!filter.userId || r.userId === filter.userId)).map((r) => this.toRecord(r));
    }

    async readTokens(workspaceId: string, id: string): Promise<TokenSet | null> {
        const r = this.rows.get(id);
        if (!r || r.workspaceId !== workspaceId) return null;
        return { status: r.status, refreshToken: r.refreshToken, accessToken: r.accessToken, accessTokenExpiresAt: r.accessTokenExpiresAt };
    }

    async saveAccessToken(workspaceId: string, id: string, input: { accessToken: string; expiresAt: Date; refreshToken?: string }) {
        const r = this.rows.get(id);
        if (!r || r.workspaceId !== workspaceId || r.status === "revoked") return;
        r.accessToken = input.accessToken;
        r.accessTokenExpiresAt = input.expiresAt;
        if (input.refreshToken) r.refreshToken = input.refreshToken;
        r.status = "active";
        r.lastError = null;
    }

    async markRevoked(workspaceId: string, id: string, reason: RevokeReason) {
        const r = this.rows.get(id);
        if (!r || r.workspaceId !== workspaceId) return false;
        r.status = "revoked";
        r.refreshToken = null;
        r.accessToken = null;
        r.accessTokenExpiresAt = null;
        r.lastError = reason;
        r.lastErrorAt = new Date(this.now());
        r.revokedAt = new Date(this.now());
        return true;
    }

    async markError(workspaceId: string, id: string, message: string) {
        const r = this.rows.get(id);
        if (!r || r.workspaceId !== workspaceId || r.status === "revoked") return;
        r.status = "error";
        r.lastError = message;
        r.lastErrorAt = new Date(this.now());
    }

    async replaceCalendars(workspaceId: string, connectionId: string, calendars: ProviderCalendar[]) {
        const keep = new Set(calendars.map((c) => c.id));
        for (const [id, c] of this.calendars) if (c.workspaceId === workspaceId && c.connectionId === connectionId && !keep.has(c.externalId)) this.calendars.delete(id);
        for (const c of calendars) {
            const found = [...this.calendars.values()].find((x) => x.workspaceId === workspaceId && x.connectionId === connectionId && x.externalId === c.id);
            const writable = c.accessRole === "owner" || c.accessRole === "writer";
            this.calendars.set(found?.id ?? randomUUID(), {
                id: found?.id ?? "",
                workspaceId,
                connectionId,
                externalId: c.id,
                summary: c.summary,
                timeZone: c.timeZone,
                accessRole: c.accessRole,
                isPrimary: c.primary,
                selectedForAvailability: found ? found.selectedForAvailability : c.primary,
                selectedForBooking: found ? found.selectedForBooking : c.primary && writable,
            });
        }
        for (const [k, v] of this.calendars) if (!v.id) this.calendars.set(k, { ...v, id: k });
        return this.listCalendars(workspaceId, connectionId);
    }

    async listCalendars(workspaceId: string, connectionId: string) {
        return [...this.calendars.values()].filter((c) => c.workspaceId === workspaceId && c.connectionId === connectionId).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.summary.localeCompare(b.summary));
    }

    async deleteCalendars(workspaceId: string, connectionId: string) {
        for (const [id, c] of this.calendars) if (c.workspaceId === workspaceId && c.connectionId === connectionId) this.calendars.delete(id);
    }

    async getCalendar(workspaceId: string, calendarId: string) {
        const c = this.calendars.get(calendarId);
        if (!c || c.workspaceId !== workspaceId) return null;
        const conn = this.rows.get(c.connectionId);
        return conn ? { ...c, connectionUserId: conn.userId } : null;
    }

    async updateCalendarSelection(workspaceId: string, calendarId: string, patch: { selectedForAvailability?: boolean; selectedForBooking?: boolean }) {
        const c = this.calendars.get(calendarId);
        if (!c || c.workspaceId !== workspaceId) return null;
        if (patch.selectedForAvailability !== undefined) c.selectedForAvailability = patch.selectedForAvailability;
        if (patch.selectedForBooking !== undefined) c.selectedForBooking = patch.selectedForBooking;
        return c;
    }

    async createState(input: OAuthStateInput) {
        this.states.set(input.stateHash, {
            id: randomUUID(),
            stateHash: input.stateHash,
            workspaceId: input.workspaceId,
            userId: input.userId,
            codeVerifier: input.codeVerifier,
            binderHash: input.binderHash,
            redirectOrigin: input.redirectOrigin,
            redirectPath: input.redirectPath,
            scopes: input.scopes,
            expiresAt: this.now() + input.ttlSeconds * 1000,
            usedAt: null,
        });
    }

    async claimState(stateHash: string): Promise<ClaimResult> {
        const s = this.states.get(stateHash);
        if (!s) return { ok: false, reason: "unknown" };
        if (s.usedAt !== null) return { ok: false, reason: "used" };
        if (s.expiresAt <= this.now()) return { ok: false, reason: "expired" };
        s.usedAt = this.now();
        const { stateHash: _h, expiresAt: _e, usedAt: _u, ...state } = s;
        return { ok: true, state };
    }

    async countOpenStates(workspaceId: string, userId: string) {
        return [...this.states.values()].filter((s) => s.workspaceId === workspaceId && s.userId === userId && s.usedAt === null && s.expiresAt > this.now()).length;
    }

    async purgeStates() {}
}
