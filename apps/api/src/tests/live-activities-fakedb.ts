/** An in memory stand in for live_activity_tokens, live_activity_prefs and push_preferences, matched by the SQL the live services write. */
export type LiveToken = { id: string; user_id: string; workspace_id: string | null; platform: string; type: string; token: string; kind: string | null; entity_id: string | null; activity_id: string | null; bundle_id: string | null; app_version: string | null; revoked_at: Date | null; last_seen_at: Date };

export const fake = {
    tokens: [] as LiveToken[],
    kinds: new Map<string, string>(),
    prefs: new Map<string, any>(),
    sql: [] as string[],
    reset() {
        this.tokens = [];
        this.kinds = new Map();
        this.prefs = new Map();
        this.sql = [];
    },
    add(t: Partial<LiveToken> & { user_id: string; token: string; platform: string; type: string }) {
        this.tokens.push({ id: `id-${t.token}`, workspace_id: "ws-1", kind: null, entity_id: null, activity_id: null, bundle_id: "com.plutomis.app", app_version: null, revoked_at: null, last_seen_at: new Date(), ...t });
    },
};

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

async function run(sqlRaw: string, params: any[] = []): Promise<any> {
    const sql = norm(sqlRaw);
    fake.sql.push(sql);
    if (sql.startsWith("SELECT id FROM live_activity_tokens WHERE token = ? AND user_id = ?")) {
        const t = fake.tokens.find((x) => x.token === params[0] && x.user_id === params[1]);
        return t ? [{ id: t.id }] : [];
    }
    if (sql.startsWith("SELECT id FROM live_activity_tokens WHERE token = ?")) {
        const t = fake.tokens.find((x) => x.token === params[0]);
        return t ? [{ id: t.id }] : [];
    }
    if (sql.startsWith("UPDATE live_activity_tokens SET user_id = ?")) {
        const [user_id, workspace_id, platform, type, kind, entity_id, activity_id, bundle_id, app_version, id] = params;
        Object.assign(fake.tokens.find((x) => x.id === id)!, { user_id, workspace_id, platform, type, kind, entity_id, activity_id, bundle_id, app_version, revoked_at: null, last_seen_at: new Date() });
        return { affectedRows: 1 };
    }
    if (sql.startsWith("INSERT INTO live_activity_tokens")) {
        const [id, user_id, workspace_id, platform, type, token, kind, entity_id, activity_id, bundle_id, app_version] = params;
        fake.tokens.push({ id, user_id, workspace_id, platform, type, token, kind, entity_id, activity_id, bundle_id, app_version, revoked_at: null, last_seen_at: new Date() });
        return { affectedRows: 1 };
    }
    if (sql.startsWith("UPDATE live_activity_tokens SET revoked_at = NOW(3) WHERE id = ? AND user_id = ?")) {
        const t = fake.tokens.find((x) => x.id === params[0] && x.user_id === params[1] && !x.revoked_at);
        if (t) t.revoked_at = new Date();
        return { affectedRows: t ? 1 : 0 };
    }
    if (sql.startsWith("UPDATE live_activity_tokens SET revoked_at = NOW(3) WHERE revoked_at IS NULL AND token IN")) {
        let n = 0;
        for (const t of fake.tokens) if (!t.revoked_at && params.includes(t.token)) ((t.revoked_at = new Date()), n++);
        return { affectedRows: n };
    }
    if (sql.startsWith("SELECT token, platform, type, bundle_id, kind, entity_id FROM live_activity_tokens WHERE user_id = ?")) {
        return fake.tokens.filter((t) => t.user_id === params[0] && !t.revoked_at);
    }
    if (sql.startsWith("DELETE FROM live_activity_tokens")) return { affectedRows: 0 };
    if (sql.startsWith("SELECT kinds FROM live_activity_prefs")) {
        const k = fake.kinds.get(params[0]);
        return k ? [{ kinds: k }] : [];
    }
    if (sql.startsWith("INSERT INTO live_activity_prefs")) {
        fake.kinds.set(params[0], params[1]);
        return { affectedRows: 1 };
    }
    if (sql.startsWith("SELECT categories, quiet_hours_start")) {
        const p = fake.prefs.get(params[0]);
        return p ? [p] : [];
    }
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
