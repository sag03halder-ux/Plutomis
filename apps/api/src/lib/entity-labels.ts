/**
 * Display data (label and href) for entities, read from the database in the caller's workspace. Clients never
 * supply either, and an id that is not found in the workspace (missing or another tenant's) comes back as
 * "Unavailable" with no href, so nothing about a foreign object leaks.
 */
import { query } from "@plutomis/db";
import { listWorkspaceMembers } from "./workspace-role.js";

export type EntityDisplay = { type: string; id: string; label: string; href: string | null };

const UNAVAILABLE = "Unavailable";
const clip = (s: unknown, n: number) => {
    const text = String(s ?? "").replace(/\s+/g, " ").trim();
    return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};
const marks = (ids: string[]) => ids.map(() => "?").join(",");

/** Client route for each type. Types without a page return null. */
export function entityHref(type: string, id: string): string | null {
    const e = encodeURIComponent(id);
    switch (type) {
        case "task":
            return `/tasks?task=${e}`;
        case "lead":
            return `/leads?lead=${e}`;
        case "lead_sheet":
            return `/lead-sheets/${e}`;
        case "campaign":
            return `/campaigndetails?id=${e}`;
        case "post":
            return `/posts?tab=review&post=${e}`;
        case "proposal":
            return `/content-automation/agent?proposal=${e}`;
        case "booking":
            return `/calendar?booking=${e}`;
        default:
            return null;
    }
}

type Loader = (workspaceId: string, ids: string[]) => Promise<Map<string, string>>;

const simple = (sql: string, pick: (row: any) => string): Loader => async (workspaceId, ids) => {
    const rows = (await query(`${sql} WHERE workspace_id = ? AND id IN (${marks(ids)})`, [workspaceId, ...ids])) as any[];
    return new Map(rows.map((r) => [r.id, pick(r)]));
};

const loaders: Record<string, Loader> = {
    lead: simple("SELECT id, name, first_name, last_name FROM leads", (r) => clip(r.name || `${r.first_name ?? ""} ${r.last_name ?? ""}`, 120) || "Lead"),
    lead_sheet: simple("SELECT id, name FROM lead_sheets", (r) => clip(r.name, 120) || "Lead sheet"),
    campaign: simple("SELECT id, name FROM campaigns", (r) => clip(r.name, 120) || "Campaign"),
    post: simple("SELECT id, content FROM generated_posts", (r) => clip(r.content, 80) || "Post"),
    proposal: simple("SELECT id, kind, reason FROM agent_proposals", (r) => clip(r.reason, 80) || clip(String(r.kind ?? "proposal").replace(/_/g, " "), 80)),
    booking: async (workspaceId, ids) => {
        const rows = (await query(`SELECT id, attendee_name FROM bookings WHERE workspace_id = ? AND id IN (${marks(ids)})`, [workspaceId, ...ids])) as any[];
        return new Map(rows.map((r) => [r.id, `Meeting with ${clip(r.attendee_name, 100) || "attendee"}`]));
    },
    task: async (workspaceId, ids) => {
        const rows = (await query(
            `SELECT t.id, t.number, t.title, p.\`key\` AS project_key FROM tasks t
         LEFT JOIN task_projects p ON p.workspace_id = t.workspace_id AND p.id = t.project_id
         WHERE t.workspace_id = ? AND t.deleted_at IS NULL AND t.id IN (${marks(ids)})`,
            [workspaceId, ...ids],
        )) as any[];
        return new Map(rows.map((r) => [r.id, `${r.project_key || "T"}-${r.number} ${clip(r.title, 120)}`]));
    },
    user: async (workspaceId, ids) => {
        // only people who can open the workspace are named
        const members = new Set((await listWorkspaceMembers(null, workspaceId)).map((m) => m.user_id));
        ids = ids.filter((id) => members.has(id));
        if (ids.length === 0) return new Map();
        const rows = (await query(
            `SELECT u.id, u.name, up.full_name FROM \`user\` u
         LEFT JOIN user_profiles up ON up.auth_user_id COLLATE utf8mb4_unicode_ci = u.id
         WHERE u.id IN (${marks(ids)})`,
            ids,
        )) as any[];
        return new Map(rows.map((r) => [r.id, clip(r.full_name || r.name, 120) || "Member"]));
    },
};

/** Labels for refs, in the same order as the input. Unknown types, missing and foreign ids are "Unavailable". */
export async function describeEntities(workspaceId: string, refs: { type: string; id: string }[]): Promise<EntityDisplay[]> {
    const byType = new Map<string, Set<string>>();
    for (const r of refs) {
        if (!loaders[r.type]) continue;
        if (!byType.has(r.type)) byType.set(r.type, new Set());
        byType.get(r.type)!.add(r.id);
    }
    const found = new Map<string, string>();
    for (const [type, ids] of byType) {
        const labels = await loaders[type](workspaceId, [...ids]);
        for (const [id, label] of labels) found.set(`${type}/${id}`, label);
    }
    return refs.map((r) => {
        const label = found.get(`${r.type}/${r.id}`);
        return label ? { type: r.type, id: r.id, label, href: entityHref(r.type, r.id) } : { type: r.type, id: r.id, label: UNAVAILABLE, href: null };
    });
}
