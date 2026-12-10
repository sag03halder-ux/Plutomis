/** A tiny in memory stand in for the three mobile push tables, matched by the SQL the services write. Used by the mobile push tests. */
export type Token = { id: string; user_id: string; workspace_id: string | null; platform: string; token: string; app_version: string | null; device_name: string | null; revoked_at: Date | null; last_seen_at: Date };

export const fake = {
    tokens: [] as Token[],
    prefs: new Map<string, any>(),
    reminders: [] as { booking_id: string; kind: string; starts_at: string; user_id: string }[],
    bookings: [] as any[],
    sql: [] as string[],
    reset() {
        this.tokens = [];
        this.prefs = new Map();
        this.reminders = [];
        this.bookings = [];
        this.sql = [];
    },
};

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

async function run(sqlRaw: string, params: any[] = []): Promise<any> {
    const sql = norm(sqlRaw);
    fake.sql.push(sql);
    if (sql.startsWith("SELECT id, user_id FROM device_push_tokens WHERE token = ?")) {
        const t = fake.tokens.find((x) => x.token === params[0]);
        return t ? [{ id: t.id, user_id: t.user_id }] : [];
    }
    if (sql.startsWith("SELECT id FROM device_push_tokens WHERE token = ? AND user_id = ?")) {
        const t = fake.tokens.find((x) => x.token === params[0] && x.user_id === params[1]);
        return t ? [{ id: t.id }] : [];
    }
    if (sql.startsWith("UPDATE device_push_tokens SET user_id = ?, workspace_id = ?")) {
        const [user_id, workspace_id, platform, app_version, device_name, id] = params;
        const t = fake.tokens.find((x) => x.id === id)!;
        Object.assign(t, { user_id, workspace_id, platform, app_version, device_name, revoked_at: null, last_seen_at: new Date() });
        return { affectedRows: 1 };
    }
    if (sql.startsWith("INSERT INTO device_push_tokens")) {
        const [id, user_id, workspace_id, platform, token, app_version, device_name] = params;
        fake.tokens.push({ id, user_id, workspace_id, platform, token, app_version, device_name, revoked_at: null, last_seen_at: new Date() });
        return { affectedRows: 1 };
    }
    if (sql.startsWith("UPDATE device_push_tokens SET revoked_at = NOW(3) WHERE id = ? AND user_id = ?")) {
        const t = fake.tokens.find((x) => x.id === params[0] && x.user_id === params[1] && !x.revoked_at);
        if (t) t.revoked_at = new Date();
        return { affectedRows: t ? 1 : 0 };
    }
    if (sql.startsWith("UPDATE device_push_tokens SET revoked_at = NOW(3) WHERE revoked_at IS NULL AND token IN")) {
        let n = 0;
        for (const t of fake.tokens) if (!t.revoked_at && params.includes(t.token)) ((t.revoked_at = new Date()), n++);
        return { affectedRows: n };
    }
    if (sql.startsWith("SELECT token, platform FROM device_push_tokens WHERE user_id = ? AND revoked_at IS NULL")) {
        return fake.tokens.filter((t) => t.user_id === params[0] && !t.revoked_at).map((t) => ({ token: t.token, platform: t.platform }));
    }
    if (sql.startsWith("SELECT DISTINCT user_id FROM device_push_tokens")) {
        return [...new Set(fake.tokens.filter((t) => !t.revoked_at && params.includes(t.user_id)).map((t) => t.user_id))].map((user_id) => ({ user_id }));
    }
    if (sql.startsWith("SELECT categories, quiet_hours_start")) {
        const p = fake.prefs.get(params[0]);
        return p ? [p] : [];
    }
    if (sql.startsWith("INSERT INTO push_preferences")) {
        const [user_id, categories, quiet_hours_start, quiet_hours_end, timezone] = params;
        fake.prefs.set(user_id, { categories, quiet_hours_start, quiet_hours_end, timezone, updated_at: new Date("2026-11-02T10:00:00Z") });
        return { affectedRows: 1 };
    }
    if (sql.startsWith("SELECT id, workspace_id, host_user_id, attendee_name, starts_at FROM bookings")) {
        return fake.bookings.filter((b) => b.status === "confirmed" && b.starts_at_ms > Date.parse(`${params[0].replace(" ", "T")}Z`) && b.starts_at_ms <= Date.parse(`${params[1].replace(" ", "T")}Z`)).map((b) => ({ ...b, starts_at: new Date(b.starts_at_ms) }));
    }
    if (sql.startsWith("INSERT IGNORE INTO mobile_push_reminders")) {
        const [booking_id, starts_at, user_id] = params;
        if (fake.reminders.some((r) => r.booking_id === booking_id && r.kind === "starting" && r.starts_at === starts_at)) return { affectedRows: 0 };
        fake.reminders.push({ booking_id, kind: "starting", starts_at, user_id });
        return { affectedRows: 1 };
    }
    if (sql.startsWith("DELETE FROM")) return { affectedRows: 0 };
    throw new Error(`fake db: unexpected SQL: ${sql}`);
}

export const dbModule = {
    query: async (sql: string, params?: any[]) => {
        const r = await run(sql, params);
        return Array.isArray(r) ? r : [];
    },
    queryOne: async (sql: string, params?: any[]) => {
        const r = await run(sql, params);
        return Array.isArray(r) ? (r[0] ?? null) : null;
    },
    execute: async (sql: string, params?: any[]) => run(sql, params),
    getPool: () => ({}),
};
