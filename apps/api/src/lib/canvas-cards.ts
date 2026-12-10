/**
 * Record cards on a canvas: what a card shows is looked up here, in the viewer's workspace, every time the board is read.
 *
 * A record node stores only (record_type, record_id). Nothing the client sends is ever shown as the card's label,
 * status or link. A record that is missing, deleted or in another workspace comes back as "Unavailable" with no link
 * and no summary, so a board can never reveal a title the viewer should not see.
 *
 * Each record type has one card resolver. Features register theirs when their table exists, exactly like
 * entity resolvers (lib/entity-resolvers.ts): a type with no card resolver cannot be placed on a canvas.
 */
import { query } from "@plutomis/db";

export type CardTone = "green" | "amber" | "red" | "blue" | "slate";

export type CanvasCard = {
    type: string;
    id: string;
    available: boolean;
    label: string;
    status: string | null;
    status_tone: CardTone | null;
    summary: string | null;
    /** app path to open the record, or null */
    href: string | null;
};

export type CardCore = Omit<CanvasCard, "type" | "id" | "available">;
export type CardContext = { workspaceId: string; userId: string };
/** Returns a card for each id the viewer may see; ids that are missing from the map are "Unavailable". */
export type CardResolver = (ctx: CardContext, ids: string[]) => Promise<Map<string, CardCore>>;

export const UNAVAILABLE_LABEL = "Unavailable";

const GREEN = new Set(["active", "accepted", "replied", "completed", "published", "scheduled", "done", "connected"]);
const BLUE = new Set(["review", "connection_sent", "messaged", "viewing_profile", "publishing", "in_progress", "importing"]);
const AMBER = new Set(["paused", "pending_review", "warning"]);
const RED = new Set(["failed", "rejected", "declined", "bounced", "withdrawn", "error", "cancelled"]);

export function toneFor(status: string | null | undefined): CardTone | null {
    if (!status) return null;
    const s = String(status).toLowerCase();
    if (GREEN.has(s)) return "green";
    if (BLUE.has(s)) return "blue";
    if (AMBER.has(s)) return "amber";
    if (RED.has(s)) return "red";
    return "slate";
}

const clip = (s: unknown, n: number) => {
    const t = String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
};

const marks = (ids: string[]) => ids.map(() => "?").join(",");

const resolvers = new Map<string, CardResolver>();

export function registerCanvasCardResolver(type: string, resolver: CardResolver): void {
    resolvers.set(type, resolver);
}
export function hasCanvasCardResolver(type: string): boolean {
    return resolvers.has(type);
}
export function canvasCardTypes(): string[] {
    return [...resolvers.keys()];
}

function core(label: string, status: string | null, summary: string | null, href: string | null): CardCore {
    return { label: clip(label, 120) || "Untitled", status, status_tone: toneFor(status), summary: summary ? clip(summary, 160) : null, href };
}

// ---------------------------------------------------------------------------
// Built in record types. Every statement filters by the workspace of the verified request.
// ---------------------------------------------------------------------------

registerCanvasCardResolver("lead", async ({ workspaceId }, ids) => {
    const rows = (await query(
        `SELECT id, name, headline, current_company, status FROM leads WHERE workspace_id = ? AND id IN (${marks(ids)})`,
        [workspaceId, ...ids],
    )) as any[];
    return new Map(rows.map((r) => [r.id, core(r.name || "Lead", r.status ?? null, [r.headline, r.current_company].filter(Boolean).join(" at "), "/leads")]));
});

registerCanvasCardResolver("lead_sheet", async ({ workspaceId }, ids) => {
    const rows = (await query(
        `SELECT id, name, type, lead_count, import_status FROM lead_sheets WHERE workspace_id = ? AND id IN (${marks(ids)})`,
        [workspaceId, ...ids],
    )) as any[];
    return new Map(rows.map((r) => [r.id, core(r.name || "Lead sheet", r.import_status ?? null, `${Number(r.lead_count ?? 0)} leads`, `/lead-sheets/${r.id}`)]));
});

registerCanvasCardResolver("campaign", async ({ workspaceId }, ids) => {
    const rows = (await query(
        `SELECT id, name, status, total_leads, sent_count, accepted_count, replies_received_count FROM campaigns WHERE workspace_id = ? AND id IN (${marks(ids)})`,
        [workspaceId, ...ids],
    )) as any[];
    return new Map(
        rows.map((r) => [
            r.id,
            core(r.name || "Campaign", r.status ?? null, `${Number(r.total_leads ?? 0)} leads, ${Number(r.sent_count ?? 0)} sent, ${Number(r.accepted_count ?? 0)} accepted, ${Number(r.replies_received_count ?? 0)} replied`, `/campaigndetails?id=${encodeURIComponent(r.id)}`),
        ]),
    );
});

/** A post is a row of generated_posts (AI draft) or scheduled_posts (manual). */
registerCanvasCardResolver("post", async ({ workspaceId }, ids) => {
    const out = new Map<string, CardCore>();
    const generated = (await query(`SELECT id, status, content, primary_topic FROM generated_posts WHERE workspace_id = ? AND id IN (${marks(ids)})`, [workspaceId, ...ids])) as any[];
    for (const r of generated) out.set(r.id, core(r.primary_topic || clip(r.content, 70) || "Post", r.status ?? null, clip(r.content, 160), "/posts"));
    const manual = (await query(`SELECT id, status, text FROM scheduled_posts WHERE workspace_id = ? AND id IN (${marks(ids)})`, [workspaceId, ...ids])) as any[];
    for (const r of manual) if (!out.has(r.id)) out.set(r.id, core(clip(r.text, 70) || "Post", r.status ?? null, clip(r.text, 160), "/posts"));
    return out;
});

/** A canvas can sit on another canvas. A private board only resolves for the person who made it. */
registerCanvasCardResolver("canvas", async ({ workspaceId, userId }, ids) => {
    const rows = (await query(
        `SELECT id, title, description, archived_at FROM canvases
       WHERE workspace_id = ? AND deleted_at IS NULL AND (visibility = 'workspace' OR created_by = ?) AND id IN (${marks(ids)})`,
        [workspaceId, userId, ...ids],
    )) as any[];
    return new Map(rows.map((r) => [r.id, core(r.title, r.archived_at ? "archived" : null, r.description, `/canvas/${r.id}`)]));
});

// ---------------------------------------------------------------------------

export type RecordRef = { type: string; id: string };
export const cardKey = (ref: RecordRef) => `${ref.type}/${ref.id}`;

/**
 * Cards for a set of references, keyed `type/id`. Every requested reference gets an entry: a card, or "Unavailable".
 * A resolver that throws marks only its own type unavailable; one broken table does not blank the board.
 */
export async function resolveCards(ctx: CardContext, refs: RecordRef[], log?: { warn?: (...a: any[]) => void }): Promise<Record<string, CanvasCard>> {
    const byType = new Map<string, Set<string>>();
    for (const r of refs) {
        if (!byType.has(r.type)) byType.set(r.type, new Set());
        byType.get(r.type)!.add(r.id);
    }
    const out: Record<string, CanvasCard> = {};
    for (const [type, idSet] of byType) {
        const ids = [...idSet];
        let found = new Map<string, CardCore>();
        const resolver = resolvers.get(type);
        if (resolver) {
            try {
                found = await resolver(ctx, ids);
            } catch (err) {
                log?.warn?.({ err: String(err), type }, "[canvas] card resolver failed");
            }
        }
        for (const id of ids) {
            const hit = found.get(id);
            out[`${type}/${id}`] = hit
                ? { type, id, available: true, ...hit }
                : { type, id, available: false, label: UNAVAILABLE_LABEL, status: null, status_tone: null, summary: null, href: null };
        }
    }
    return out;
}
