/**
 * The Business Profile tier of the bot's effective configuration: what the profile says that the reply bot and the booking bot read.
 *
 *   voice     the SENDER's own business_voices row (the person whose LinkedIn account sends the reply); without one the workspace default voice;
 *             without that the legacy active post_content_configs row (a workspace that has not been backfilled or whose migration 67 is not applied).
 *             The avoid lists add up: the workspace default's words are never dropped because the sender has a voice of their own.
 *             Nothing found anywhere = no voice ("no voice imported yet": the bot then writes in a plain first-person style and never invents one).
 *   segments  the ICP segments with their fit criteria (the bot's "different here" override may narrow them, see the resolver)
 *   red lines forbidden words, claims and topics (stricter wins, merged by the resolver)
 *
 * Read only and workspace scoped. A missing table (migration 67 not applied) gives an empty tier so the bot keeps working as before.
 */
import { query, queryOne } from "@plutomis/db";
import { PROFILE_LIMITS, emptyProfileTier, normalizeList, normalizeRedLines, stringToWords, type ProfileTierInput } from "../../lib/business-profile.js";
import { profileTablesMissing, rowToSegment } from "../business-profile/profile.service.js";

const parseList = (v: unknown): string[] => {
    if (Array.isArray(v)) return normalizeList(v, PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length);
    if (typeof v !== "string" || !v) return [];
    try {
        return normalizeList(JSON.parse(v), PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length);
    } catch {
        return [];
    }
};

type VoiceCols = { prompt: string | null; tone: string | null; audience: string | null; forbidden_words: string[] };
const fromRow = (r: any): VoiceCols => ({
    prompt: String(r.voice_prompt ?? "").trim() || null,
    tone: String(r.tone ?? "").trim() || null,
    audience: String(r.audience ?? "").trim() || null,
    forbidden_words: parseList(r.forbidden_words),
});
const hasContent = (v: VoiceCols) => !!(v.prompt || v.tone || v.audience || v.forbidden_words.length);

async function legacyVoice(workspaceId: string): Promise<VoiceCols | null> {
    const row = (await queryOne(
        `SELECT voice_prompt, voice_tone, voice_audience, forbidden_words FROM post_content_configs WHERE workspace_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1`,
        [workspaceId],
    )) as any;
    if (!row) return null;
    const v: VoiceCols = {
        prompt: String(row.voice_prompt ?? "").trim() || null, tone: String(row.voice_tone ?? "").trim() || null, audience: String(row.voice_audience ?? "").trim() || null,
        forbidden_words: stringToWords(row.forbidden_words),
    };
    return hasContent(v) ? v : null;
}

export async function loadProfileTier(workspaceId: string, senderUserId: string | null = null): Promise<ProfileTierInput> {
    const tier = emptyProfileTier();
    try {
        const profile = (await queryOne(`SELECT red_lines, meetings_good_fit_only FROM business_profiles WHERE workspace_id = ? LIMIT 1`, [workspaceId])) as any;
        tier.present = !!profile;
        if (profile) {
            let rl: any = null;
            try {
                rl = typeof profile.red_lines === "string" ? JSON.parse(profile.red_lines) : profile.red_lines;
            } catch {
                rl = null;
            }
            tier.red_lines = normalizeRedLines(rl && typeof rl === "object" ? rl : null);
            tier.meetings_good_fit_only = Number(profile.meetings_good_fit_only) === 1;
        }
        const segs = (await query(`SELECT * FROM business_icp_segments WHERE workspace_id = ? ORDER BY position ASC, created_at ASC, id ASC`, [workspaceId])) as any[];
        tier.segments = segs.map(rowToSegment);
        const voices = (await query(`SELECT * FROM business_voices WHERE workspace_id = ? AND (user_id IS NULL ${senderUserId ? "OR user_id = ?" : ""})`, senderUserId ? [workspaceId, senderUserId] : [workspaceId])) as any[];
        const own = senderUserId ? voices.find((r) => r.user_id === senderUserId) : null;
        const dflt = voices.find((r) => r.user_id === null || r.user_id === undefined);
        const ownV = own ? fromRow(own) : null;
        const dfltV = dflt ? fromRow(dflt) : null;
        if (ownV && hasContent(ownV)) {
            const words = normalizeList([...ownV.forbidden_words, ...(dfltV?.forbidden_words ?? [])], PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length);
            tier.voice = { row: { ...ownV, forbidden_words: words }, from: "sender", user_id: senderUserId };
        } else if (dfltV && hasContent(dfltV)) {
            tier.voice = { row: dfltV, from: "workspace_default", user_id: null };
        }
    } catch (err) {
        if (!profileTablesMissing(err)) throw err;
    }
    if (!tier.voice.row) {
        const legacy = await legacyVoice(workspaceId);
        if (legacy) tier.voice = { row: legacy, from: "legacy", user_id: null };
    }
    return tier;
}
