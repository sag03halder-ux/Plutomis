/**
 * A small in-memory stand-in for @plutomis/db that understands exactly the statements the consent ledger, bounce, unsubscribe and send-gate code
 * runs. It enforces the unique keys of migration 221 (and activity_events') so idempotency is really exercised. Anything it does not know is a no-op
 * (execute) or null / [] (queryOne / query). Used with vi.mock("@plutomis/db", ...) so the REAL services, the REAL recordActivity validation and the
 * REAL entity resolvers run; only the database is fake.
 */
export type Row = Record<string, any>;

export function createFakeDb() {
    const t = {
        consent_records: [] as Row[],
        channel_suppressions: [] as Row[],
        email_bounces: [] as Row[],
        activity_events: [] as Row[],
        activity_event_entities: [] as Row[],
        email_events: [] as Row[],
        email_account_deliverability: [] as Row[],
        leads: [] as Row[],
        email_accounts: [] as Row[],
        email_replies: [] as Row[],
        contact_suppressions: [] as Row[],
        email_blacklist: [] as Row[],
        person_identifiers: [] as Row[],
    };
    const calls: { sql: string; params: any[] }[] = [];
    const norm = (sql: string) => sql.replace(/\s+/g, " ").trim();
    const find = (rows: Row[], pred: (r: Row) => boolean) => rows.find(pred) ?? null;

    async function execute(sqlRaw: string, params: any[] = []) {
        const sql = norm(sqlRaw);
        calls.push({ sql, params });
        let m: RegExpExecArray | null;
        if (/^INSERT IGNORE INTO consent_records/.test(sql)) {
            const [id, workspace_id, person_id, channel, identifier_norm, status, legal_basis, source, source_ref, evidence_json, recorded_at] = params;
            if (source_ref != null && find(t.consent_records, (r) => r.workspace_id === workspace_id && r.source === source && r.source_ref === source_ref)) return { affectedRows: 0 };
            t.consent_records.push({ id, workspace_id, person_id, channel, identifier_norm, status, legal_basis, source, source_ref, evidence_json, recorded_at });
            return { affectedRows: 1 };
        }
        if (/^INSERT IGNORE INTO channel_suppressions/.test(sql)) {
            const [id, workspace_id, channel, identifier_norm, person_id, reason, source, source_ref, evidence_json] = params;
            if (find(t.channel_suppressions, (r) => r.workspace_id === workspace_id && r.channel === channel && r.identifier_norm === identifier_norm)) return { affectedRows: 0 };
            t.channel_suppressions.push({ id, workspace_id, channel, identifier_norm, person_id, reason, source, source_ref, evidence_json, created_at: new Date(), lifted_at: null });
            return { affectedRows: 1 };
        }
        if (/^UPDATE channel_suppressions SET lifted_at = NULL/.test(sql)) {
            const [reason, source, source_ref, evidence_json, , id] = params;
            const r = find(t.channel_suppressions, (x) => x.id === id);
            if (r) Object.assign(r, { lifted_at: null, reason, source, source_ref, evidence_json });
            return { affectedRows: r ? 1 : 0 };
        }
        if (/^UPDATE channel_suppressions SET lifted_at = NOW\(3\), lifted_by_user_id = \? WHERE id = \?/.test(sql)) {
            const [by, id, workspace_id] = params;
            const r = find(t.channel_suppressions, (x) => x.id === id && x.workspace_id === workspace_id && !x.lifted_at);
            if (r) Object.assign(r, { lifted_at: new Date(), lifted_by_user_id: by });
            return { affectedRows: r ? 1 : 0 };
        }
        if (/^UPDATE channel_suppressions SET lifted_at = NOW\(3\)/.test(sql)) {
            const reasons = /reason IN \(([^)]*)\)/.exec(sql)?.[1]?.split(",").map((x) => x.trim().replace(/'/g, ""));
            const [by, workspace_id, channel, identifier_norm] = params;
            let n = 0;
            for (const r of t.channel_suppressions) {
                if (r.workspace_id === workspace_id && r.channel === channel && r.identifier_norm === identifier_norm && !r.lifted_at && (!reasons || reasons.includes(r.reason))) {
                    r.lifted_by_user_id = by;
                    r.lifted_at = new Date();
                    n++;
                }
            }
            return { affectedRows: n };
        }
        if (/^INSERT IGNORE INTO contact_suppressions/.test(sql)) {
            const [id, workspace_id, key_kind, key_hash, provider_id, lead_id, reason] = params;
            if (find(t.contact_suppressions, (r) => r.workspace_id === workspace_id && r.key_hash === key_hash)) return { affectedRows: 0 };
            t.contact_suppressions.push({ id, workspace_id, key_kind, key_hash, provider_id, lead_id, reason, created_at: new Date(), lifted_at: null });
            return { affectedRows: 1 };
        }
        if (/^UPDATE contact_suppressions SET lifted_at = NOW\(3\), lifted_by_user_id = \? WHERE workspace_id = \? AND lifted_at IS NULL AND key_hash IN/.test(sql)) {
            const [by, workspace_id, ...hashes] = params;
            let n = 0;
            for (const r of t.contact_suppressions) if (r.workspace_id === workspace_id && !r.lifted_at && hashes.includes(r.key_hash)) { r.lifted_at = new Date(); r.lifted_by_user_id = by; n++; }
            return { affectedRows: n };
        }
        if (/^INSERT IGNORE INTO email_bounces/.test(sql)) {
            const [id, workspace_id, email_account_id, recipient_norm, bounce_type, source, source_ref, smtp_code, enhanced_code, diagnostic, lead_id, message_id, occurred_at] = params;
            if (find(t.email_bounces, (r) => r.workspace_id === workspace_id && r.source === source && r.source_ref === source_ref)) return { affectedRows: 0 };
            t.email_bounces.push({ id, workspace_id, email_account_id, recipient_norm, bounce_type, source, source_ref, smtp_code, enhanced_code, diagnostic, lead_id, message_id, occurred_at });
            return { affectedRows: 1 };
        }
        if (/^INSERT IGNORE INTO activity_events/.test(sql)) {
            const [id, workspace_id, actor_type, actor_id, on_behalf, entity_type, entity_id, action, payload_json, occurred_at, source, source_ref] = params;
            if (find(t.activity_events, (r) => r.workspace_id === workspace_id && r.source === source && r.source_ref === source_ref)) return { affectedRows: 0 };
            t.activity_events.push({ id, workspace_id, actor_type, actor_id, entity_type, entity_id, action, payload: payload_json ? JSON.parse(payload_json) : null, occurred_at, source, source_ref });
            return { affectedRows: 1 };
        }
        if (/^INSERT IGNORE INTO activity_event_entities/.test(sql)) {
            const [event_id, workspace_id, entity_type, entity_id] = params;
            if (!find(t.activity_event_entities, (r) => r.event_id === event_id && r.entity_type === entity_type && r.entity_id === entity_id)) t.activity_event_entities.push({ event_id, workspace_id, entity_type, entity_id });
            return { affectedRows: 1 };
        }
        if (/^INSERT INTO email_events/.test(sql)) {
            if (/\(id, workspace_id, email_account_id, lead_id, message_id, event_type, timestamp, metadata\)/.test(sql)) {
                const [id, workspace_id, email_account_id, lead_id, message_id, event_type, timestamp, metadata] = params;
                t.email_events.push({ id, workspace_id, email_account_id, lead_id, message_id, event_type, timestamp, metadata });
            } else if (/'unsubscribed'/.test(sql)) {
                const [id, workspace_id, email_account_id, lead_id, timestamp, metadata] = params;
                t.email_events.push({ id, workspace_id, email_account_id, lead_id, event_type: "unsubscribed", timestamp, metadata });
            } else {
                const [id, workspace_id, email_account_id, lead_id, event_type, timestamp, metadata] = params;
                t.email_events.push({ id, workspace_id, email_account_id, lead_id, event_type, timestamp, metadata });
            }
            return { affectedRows: 1 };
        }
        if (/^UPDATE email_accounts SET status = 'paused'/.test(sql)) {
            const [error_message, id, workspace_id] = params;
            const r = find(t.email_accounts, (x) => x.id === id && x.workspace_id === workspace_id && x.status === "active");
            if (r) Object.assign(r, { status: "paused", error_message });
            return { affectedRows: r ? 1 : 0 };
        }
        if ((m = /^INSERT INTO email_account_deliverability/.exec(sql))) {
            const [email_account_id, workspace_id, autopause_reason, autopause_rate] = params;
            const r = find(t.email_account_deliverability, (x) => x.email_account_id === email_account_id);
            if (r) Object.assign(r, { autopaused_at: new Date(), autopause_reason, autopause_rate });
            else t.email_account_deliverability.push({ email_account_id, workspace_id, autopaused_at: new Date(), autopause_reason, autopause_rate });
            return { affectedRows: 1 };
        }
        return { affectedRows: 1 };
    }

    async function queryOne(sqlRaw: string, params: any[] = []) {
        const sql = norm(sqlRaw);
        calls.push({ sql, params });
        if (/FROM channel_suppressions WHERE workspace_id = \? AND channel = \? AND identifier_norm = \? AND lifted_at IS NULL/.test(sql)) {
            const [ws, channel, ident] = params;
            return find(t.channel_suppressions, (r) => r.workspace_id === ws && r.channel === channel && r.identifier_norm === ident && !r.lifted_at);
        }
        if (/^SELECT id, lifted_at FROM channel_suppressions/.test(sql)) {
            const [ws, channel, ident] = params;
            return find(t.channel_suppressions, (r) => r.workspace_id === ws && r.channel === channel && r.identifier_norm === ident);
        }
        if (/^SELECT id FROM channel_suppressions WHERE workspace_id = \? AND channel = 'email'/.test(sql)) {
            const [ws, ident] = params;
            return find(t.channel_suppressions, (r) => r.workspace_id === ws && r.channel === "email" && r.identifier_norm === ident && !r.lifted_at);
        }
        if (/^SELECT id FROM email_events WHERE workspace_id = \? AND email_account_id = \? AND event_type = \? AND message_id = \?/.test(sql)) {
            const [ws, acct, type, mid] = params;
            return find(t.email_events, (r) => r.workspace_id === ws && r.email_account_id === acct && r.event_type === type && r.message_id === mid);
        }
        if (/^SELECT id FROM consent_records WHERE/.test(sql)) {
            const [ws, source, ref] = params;
            return find(t.consent_records, (r) => r.workspace_id === ws && r.source === source && r.source_ref === ref);
        }
        if (/^SELECT id FROM activity_events WHERE/.test(sql)) {
            const [ws, source, ref] = params;
            return find(t.activity_events, (r) => r.workspace_id === ws && r.source === source && r.source_ref === ref);
        }
        if (/^SELECT id, reason, created_at, key_kind FROM contact_suppressions/.test(sql)) {
            const [ws, ...hashes] = params;
            return find(t.contact_suppressions, (r) => r.workspace_id === ws && !r.lifted_at && hashes.includes(r.key_hash));
        }
        if (/^SELECT email FROM leads WHERE id = \? AND workspace_id = \?/.test(sql)) return find(t.leads, (r) => r.id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT id, profile_id FROM leads WHERE id = \? AND workspace_id = \?/.test(sql)) return find(t.leads, (r) => r.id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT email_address FROM email_blacklist WHERE workspace_id = \? AND email_address = \?/.test(sql)) return find(t.email_blacklist, (r) => r.workspace_id === params[0] && r.email_address === params[1]);
        if (/^SELECT COUNT\(\*\) AS n FROM email_bounces WHERE .*source = 'smtp_send'/.test(sql)) {
            const [ws, acct, since] = params;
            return { n: t.email_bounces.filter((r) => r.workspace_id === ws && r.email_account_id === acct && r.source === "smtp_send" && new Date(r.occurred_at) >= since).length };
        }
        if (/^SELECT person_id FROM leads WHERE id = \?/.test(sql)) return find(t.leads, (r) => r.id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT id FROM leads WHERE workspace_id = \? AND email = \?/.test(sql)) return find(t.leads, (r) => r.workspace_id === params[0] && r.email === params[1]);
        if (/^SELECT \* FROM leads WHERE id = \?/.test(sql)) return find(t.leads, (r) => r.id === params[0]);
        if (/^SELECT \* FROM email_accounts WHERE id = \?/.test(sql)) return find(t.email_accounts, (r) => r.id === params[0]);
        if (/^SELECT id, status FROM email_accounts WHERE id = \? AND workspace_id = \?/.test(sql)) return find(t.email_accounts, (r) => r.id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT id FROM email_accounts WHERE id = \? AND workspace_id = \?/.test(sql)) return find(t.email_accounts, (r) => r.id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT id, email_address, settings_json FROM email_accounts WHERE id = \? AND workspace_id = \?/.test(sql)) return find(t.email_accounts, (r) => r.id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT id, email_address, status, error_message FROM email_accounts/.test(sql)) return find(t.email_accounts, (r) => r.id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT autopaused_at, autopause_reason, autopause_rate FROM email_account_deliverability/.test(sql)) return find(t.email_account_deliverability, (r) => r.email_account_id === params[0] && r.workspace_id === params[1]);
        if (/^SELECT autopaused_at FROM email_account_deliverability/.test(sql)) return find(t.email_account_deliverability, (r) => r.email_account_id === params[0]);
        if (/^SELECT COUNT\(\*\) AS n FROM email_replies/.test(sql)) {
            const [ws, acct, since] = params;
            return { n: t.email_replies.filter((r) => r.workspace_id === ws && r.email_account_id === acct && r.is_outgoing === 1 && new Date(r.received_at) >= since).length };
        }
        return null;
    }

    async function query(sqlRaw: string, params: any[] = []) {
        const sql = norm(sqlRaw);
        calls.push({ sql, params });
        let m: RegExpExecArray | null;
        if ((m = /^SELECT id FROM (\w+) WHERE workspace_id = \? AND id IN/.test(sql) ? /^SELECT id FROM (\w+) WHERE/.exec(sql) : null)) {
            const rows = (t as any)[m[1]!] as Row[] | undefined;
            const [ws, ...ids] = params;
            return (rows ?? []).filter((r) => r.workspace_id === ws && ids.includes(r.id)).map((r) => ({ id: r.id }));
        }
        if (/^SELECT lead_id, message_id, to_address FROM email_replies .* message_id IN \(\?, \?\)/.test(sql)) {
            const [ws, acct, a, b] = params;
            return t.email_replies.filter((r) => r.workspace_id === ws && r.email_account_id === acct && r.is_outgoing === 1 && [a, b].includes(r.message_id));
        }
        if (/^SELECT lead_id, message_id, to_address FROM email_replies .* to_address LIKE \?/.test(sql)) {
            const [ws, acct, like] = params;
            const needle = String(like).replace(/^%|%$/g, "").replace(/\\([\\%_])/g, "$1");
            return t.email_replies.filter((r) => r.workspace_id === ws && r.email_account_id === acct && r.is_outgoing === 1 && String(r.to_address).toLowerCase().includes(needle));
        }
        if (/^SELECT DISTINCT l\.id, l\.profile_id, l\.person_id FROM leads l/.test(sql)) {
            const ws = params[0];
            const emails = params.slice(1, 1 + (params.length - 2) / 2);
            const people = t.person_identifiers.filter((p) => p.workspace_id === ws && p.kind === "email" && emails.includes(p.value_norm)).map((p) => p.person_id);
            return t.leads.filter((l) => l.workspace_id === ws && (emails.includes(l.email) || (l.person_id && people.includes(l.person_id)))).map((l) => ({ id: l.id, profile_id: l.profile_id ?? null, person_id: l.person_id ?? null }));
        }
        if (/^SELECT id, profile_id, person_id FROM leads WHERE workspace_id = \? AND person_id IN/.test(sql)) {
            const [ws, ...people] = params;
            return t.leads.filter((l) => l.workspace_id === ws && people.includes(l.person_id)).map((l) => ({ id: l.id, profile_id: l.profile_id ?? null, person_id: l.person_id ?? null }));
        }
        if (/^SELECT id FROM leads WHERE workspace_id = \? AND profile_id = \?/.test(sql)) return t.leads.filter((l) => l.workspace_id === params[0] && l.profile_id === params[1]).map((l) => ({ id: l.id }));
        if (/^SELECT id, email FROM leads WHERE workspace_id = \? AND id IN/.test(sql)) {
            const [ws, ...ids] = params;
            return t.leads.filter((l) => l.workspace_id === ws && ids.includes(l.id) && l.email).map((l) => ({ id: l.id, email: l.email }));
        }
        if (/^SELECT identifier_norm, reason FROM channel_suppressions/.test(sql)) {
            const [ws, ...idents] = params;
            return t.channel_suppressions.filter((r) => r.workspace_id === ws && r.channel === "email" && !r.lifted_at && idents.includes(r.identifier_norm)).map((r) => ({ identifier_norm: r.identifier_norm, reason: r.reason }));
        }
        if (/^SELECT email_address FROM email_blacklist WHERE workspace_id = \? AND email_address = \?/.test(sql)) return t.email_blacklist.filter((r) => r.workspace_id === params[0] && r.email_address === params[1]).slice(0, 1);
        if (/^SELECT email_address FROM email_blacklist WHERE workspace_id = \? AND email_address IN/.test(sql)) {
            const [ws, ...emails] = params;
            return t.email_blacklist.filter((r) => r.workspace_id === ws && emails.includes(r.email_address)).map((r) => ({ email_address: r.email_address }));
        }
        if (/^SELECT bounce_type, COUNT\(\*\) AS n FROM email_bounces/.test(sql)) {
            const [ws, acct, since] = params;
            const by = new Map<string, number>();
            for (const r of t.email_bounces) if (r.workspace_id === ws && r.email_account_id === acct && new Date(r.occurred_at) >= since) by.set(r.bounce_type, (by.get(r.bounce_type) ?? 0) + 1);
            return [...by].map(([bounce_type, n]) => ({ bounce_type, n }));
        }
        return [];
    }

    return { t, calls, execute, query, queryOne, reset() { for (const k of Object.keys(t)) (t as any)[k].length = 0; calls.length = 0; } };
}
