/**
 * The Raise profile (migration 112): the round a founder is raising, one row per workspace, private to it. Plus the read-only prefill from the
 * Business Profile (what we do, offer, proof points, competitors), so there is one truth for those.
 * Every statement carries workspace_id from the verified request. A save merges: keys that are sent are set, null clears, omitted keys stay.
 */
import { z } from "zod";
import { execute, queryOne } from "@plutomis/db";
import { SECTORS } from "../fundraising-portfolio/vocab.js";
import { requireWrite, type CrmContext } from "../crm/common.js";
import { roundStageOf, type MatchProfile } from "./matching.js";

export const RAISE_STATUSES = ["planning", "preparing", "live", "closed"] as const;
export const BUSINESS_MODELS = ["b2b_saas", "b2c_app", "marketplace", "services", "hardware", "d2c", "other"] as const;
/** A founder picks from the sectors investors are filed under; "generalist" is a fund trait, not a company's sector. */
export const FOUNDER_SECTORS = SECTORS.filter((s) => s !== "generalist") as unknown as [string, ...string[]];

/** "" and whitespace are "nothing": null. */
const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const text = (max: number) => z.preprocess(blank, z.string().trim().max(max).nullable().optional());
const usd = z.number().finite().int().min(0).max(1_000_000_000_000).nullable().optional();
const url = z.preprocess(blank, z.string().trim().max(500).url().refine((u) => /^https:\/\//i.test(u), "Use a https link").nullable().optional());
const place = z.string().trim().min(1).max(80);

export const profileBody = z
    .object({
        round_name: text(80),
        target_usd: usd,
        min_cheque_usd: usd,
        needs_lead: z.boolean().nullable().optional(),
        sectors: z.array(z.enum(FOUNDER_SECTORS)).max(8).optional(),
        business_model: z.enum(BUSINESS_MODELS).nullable().optional(),
        geography: z.object({ company_country: z.preprocess(blank, place.nullable().optional()), operate_in: z.array(place).max(10).optional(), open_to: z.array(place).max(10).optional() }).strict().optional(),
        traction: z
            .object({
                revenue: z.number().finite().min(0).max(1_000_000_000_000).nullable().optional(),
                users: z.number().finite().int().min(0).max(10_000_000_000).nullable().optional(),
                growth: z.number().finite().min(-100).max(100_000).nullable().optional(),
                summary: text(500),
            })
            .strict()
            .optional(),
        use_of_funds: text(2000),
        runway_months: z.number().finite().int().min(0).max(120).nullable().optional(),
        existing_investors: text(1000),
        deck_url: url,
        dataroom_url: url,
        status: z.enum(RAISE_STATUSES).optional(),
    })
    .strict();
export type ProfilePatch = z.infer<typeof profileBody>;

export interface RaiseProfile {
    saved: boolean;
    round_name: string | null;
    round_stage: string | null;
    target_usd: number | null;
    min_cheque_usd: number | null;
    needs_lead: boolean | null;
    sectors: string[];
    business_model: string | null;
    geography: { company_country: string | null; operate_in: string[]; open_to: string[] };
    traction: { revenue: number | null; users: number | null; growth: number | null; summary: string | null };
    use_of_funds: string | null;
    runway_months: number | null;
    existing_investors: string | null;
    deck_url: string | null;
    dataroom_url: string | null;
    status: string;
    revision: number;
    updated_at: string | null;
}
export interface BusinessPrefill { what_we_do: string | null; offer: string | null; proof_points: string[]; competitors: string[] }

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
const json = (raw: unknown): any => {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try { return JSON.parse(raw); } catch { return null; }
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []);

export const emptyProfile = (): RaiseProfile => ({
    saved: false, round_name: null, round_stage: null, target_usd: null, min_cheque_usd: null, needs_lead: null, sectors: [], business_model: null,
    geography: { company_country: null, operate_in: [], open_to: [] }, traction: { revenue: null, users: null, growth: null, summary: null },
    use_of_funds: null, runway_months: null, existing_investors: null, deck_url: null, dataroom_url: null, status: "planning", revision: 0, updated_at: null,
});

export function profileOfRow(r: any): RaiseProfile {
    if (!r) return emptyProfile();
    const g = json(r.geography_json) ?? {};
    const t = json(r.traction_json) ?? {};
    return {
        saved: true,
        round_name: str(r.round_name),
        round_stage: roundStageOf(r.round_name),
        target_usd: num(r.target_usd),
        min_cheque_usd: num(r.min_cheque_usd),
        needs_lead: r.needs_lead === null || r.needs_lead === undefined ? null : !!Number(r.needs_lead),
        sectors: String(r.sectors ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        business_model: str(r.business_model),
        geography: { company_country: str(g.company_country), operate_in: strings(g.operate_in), open_to: strings(g.open_to) },
        traction: { revenue: num(t.revenue), users: num(t.users), growth: num(t.growth), summary: str(t.summary) },
        use_of_funds: str(r.use_of_funds),
        runway_months: num(r.runway_months),
        existing_investors: str(r.existing_investors),
        deck_url: str(r.deck_url),
        dataroom_url: str(r.dataroom_url),
        status: (RAISE_STATUSES as readonly string[]).includes(r.status) ? String(r.status) : "planning",
        revision: Number(r.revision ?? 0),
        updated_at: iso(r.updated_at),
    };
}

export async function loadProfile(workspaceId: string): Promise<RaiseProfile> {
    return profileOfRow(await queryOne<any>("SELECT * FROM raise_profiles WHERE workspace_id = ? LIMIT 1", [workspaceId]));
}

/** What the Business Profile says (read-only here). A workspace with no profile, or a database without migration 67, gives empty values. */
export async function loadBusiness(workspaceId: string): Promise<BusinessPrefill> {
    const r = await queryOne<any>("SELECT what_we_do, what_we_sell, offer_summary, proof_points, competitors FROM business_profiles WHERE workspace_id = ? LIMIT 1", [workspaceId]).catch(() => null);
    return {
        what_we_do: str(r?.what_we_do) ?? str(r?.what_we_sell),
        offer: str(r?.offer_summary),
        proof_points: strings(json(r?.proof_points)),
        competitors: strings(json(r?.competitors)),
    };
}

/** The matching inputs still empty, in the order the form asks for them. */
export function missingInputs(p: RaiseProfile): string[] {
    const out: string[] = [];
    if (!p.round_stage) out.push("round_name");
    if (!p.sectors.length) out.push("sectors");
    if (p.target_usd === null) out.push("target_usd");
    if (!p.geography.company_country && !p.geography.operate_in.length && !p.geography.open_to.length) out.push("geography");
    return out;
}
/** Matching needs at least one input; with none, every fund would be ranked on what the fund says about itself alone. */
export const profileReady = (p: RaiseProfile) => missingInputs(p).length < 4;

export const matchProfileOf = (p: RaiseProfile): MatchProfile => ({
    round_stage: p.round_stage, sectors: p.sectors, target_usd: p.target_usd, min_cheque_usd: p.min_cheque_usd,
    company_country: p.geography.company_country, operate_in: p.geography.operate_in, open_to: p.geography.open_to,
});

export async function profileView(workspaceId: string) {
    const [profile, business] = await Promise.all([loadProfile(workspaceId), loadBusiness(workspaceId)]);
    return { profile, business, missing: missingInputs(profile) };
}

let afterSave: ((workspaceId: string) => void) | null = null;
/** scores.service.ts registers here so a saved profile starts the background scoring (no import cycle). */
export const setAfterProfileSave = (fn: (workspaceId: string) => void) => { afterSave = fn; };

export async function saveProfile(ctx: CrmContext, patch: ProfilePatch) {
    requireWrite(ctx);
    const cur = await loadProfile(ctx.workspaceId);
    const pick = <K extends keyof ProfilePatch, V>(key: K, current: V): V => (patch[key] === undefined ? current : (patch[key] as unknown as V));
    const geo = patch.geography ? { company_country: patch.geography.company_country ?? null, operate_in: patch.geography.operate_in ?? [], open_to: patch.geography.open_to ?? [] } : cur.geography;
    const tr = patch.traction ? { revenue: patch.traction.revenue ?? null, users: patch.traction.users ?? null, growth: patch.traction.growth ?? null, summary: patch.traction.summary ?? null } : cur.traction;
    const m = {
        round_name: pick("round_name", cur.round_name),
        target_usd: pick("target_usd", cur.target_usd),
        min_cheque_usd: pick("min_cheque_usd", cur.min_cheque_usd),
        needs_lead: pick("needs_lead", cur.needs_lead),
        sectors: [...new Set(pick("sectors", cur.sectors))],
        business_model: pick("business_model", cur.business_model),
        use_of_funds: pick("use_of_funds", cur.use_of_funds),
        runway_months: pick("runway_months", cur.runway_months),
        existing_investors: pick("existing_investors", cur.existing_investors),
        deck_url: pick("deck_url", cur.deck_url),
        dataroom_url: pick("dataroom_url", cur.dataroom_url),
        status: pick("status", cur.status),
    };
    await execute(
        `INSERT INTO raise_profiles (workspace_id, round_name, target_usd, min_cheque_usd, needs_lead, sectors, business_model, geography_json, traction_json, use_of_funds, runway_months,
                                     existing_investors, deck_url, dataroom_url, status, revision, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON DUPLICATE KEY UPDATE round_name = VALUES(round_name), target_usd = VALUES(target_usd), min_cheque_usd = VALUES(min_cheque_usd), needs_lead = VALUES(needs_lead), sectors = VALUES(sectors),
                                 business_model = VALUES(business_model), geography_json = VALUES(geography_json), traction_json = VALUES(traction_json), use_of_funds = VALUES(use_of_funds),
                                 runway_months = VALUES(runway_months), existing_investors = VALUES(existing_investors), deck_url = VALUES(deck_url), dataroom_url = VALUES(dataroom_url),
                                 status = VALUES(status), revision = revision + 1, updated_by = VALUES(updated_by)`,
        [
            ctx.workspaceId, m.round_name, m.target_usd, m.min_cheque_usd, m.needs_lead === null ? null : m.needs_lead ? 1 : 0, m.sectors.join(","), m.business_model,
            JSON.stringify(geo), JSON.stringify(tr), m.use_of_funds, m.runway_months, m.existing_investors, m.deck_url, m.dataroom_url, m.status, ctx.userId,
        ],
    );
    try { afterSave?.(ctx.workspaceId); } catch { /* scoring starts on the next listing instead */ }
    return profileView(ctx.workspaceId);
}
