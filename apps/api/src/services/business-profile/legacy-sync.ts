/**
 * The two directions between the Business Profile and the legacy Content Automation tables. PRECEDENCE: the profile is the source of truth.
 *
 *   profile  -> legacy   (syncLegacyFromProfile) after a change made through the Business Profile (page, API, agent proposal, version restore):
 *       primary segment (summary, titles, industries) -> content_automation_settings.icp
 *       workspace default voice -> the active post_content_configs row (inserted when there is none)
 *       the feed comment prompt (ai_prompt) is rebuilt from voice + ICP + red lines when "use this voice for comments" is on
 *       KEYWORDS ARE NOT COPIED ANY MORE. There is one list per workspace (the profile keywords, services/shared-keywords.service.ts) and the
 *       Feed Automation engine, the Trend monitors, the setup page and Pluto read it from there each time. A changed list only asks the Trend
 *       monitor to look again.
 *     Only when the workspace already has a Content Automation setup (a content_automation_settings row). Engine on/off flags, schedule and limits are never touched.
 *
 *   legacy   -> profile  (writeThroughFromContentAutomation) at the end of every Content Automation save: keywords, ICP (into the primary
 *       segment, created when there is none and the ICP says something) and the voice (into the workspace default voice). A profile row is created
 *       when it does not exist, so the profile is present from the first save on.
 *
 * Reading goes the other way round (readProfileForContent): the Content Automation page shows the profile's values when the profile has them, the legacy
 * columns otherwise (keywords: always through getWorkspaceKeywords).
 *
 * A missing table (migration 67 not applied) is skipped silently so Content Automation keeps working before the migration.
 */
import { randomUUID } from "node:crypto";
import { buildCommentPrompt, normalizeKeywords } from "../../lib/content-automation.js";
import {
    PROFILE_LIMITS, emptyVoice, normalizeList, stringToWords, wordsToString, type RedLines, type SegmentRow, type VoiceRow,
} from "../../lib/business-profile.js";
import { commitChange, loadProfile, profileTablesMissing, upsertVoice, type Db, type ProfileCtx } from "./profile.service.js";
import { queueTrendRunAfterKeywordChange } from "../shared-keywords-write.service.js";

const primaryOf = (segments: SegmentRow[]): SegmentRow | null => segments.find((g) => g.is_primary) ?? segments[0] ?? null;

/** The legacy voice shape the Content Automation page and the engines use. `post_format` only lives in the legacy row. */
export function voiceToLegacy(v: VoiceRow, postFormat = "story") {
    return {
        voice_prompt: v.voice_prompt, voice_tone: v.tone || "professional", voice_audience: v.audience, forbidden_words: wordsToString(v.forbidden_words),
        post_style: v.post_style || "conversational", post_format: postFormat,
    };
}

export type ContentSnapshot = {
    keywords: string[];
    icp: { summary: string; titles: string[]; industries: string[] };
    voice: ReturnType<typeof voiceToLegacy> | null;
    red_lines: RedLines;
    /** which parts the profile actually holds (empty parts fall back to the legacy columns) */
    has: { keywords: boolean; icp: boolean; voice: boolean };
};

/**
 * What the Content Automation page should show from the profile, or null when the workspace has no profile (or the migration is missing).
 * An empty part (no keywords yet, no segment, no voice) is reported as absent so the caller keeps the legacy value.
 */
export async function readProfileForContent(db: Db, workspaceId: string): Promise<ContentSnapshot | null> {
    try {
        const p = await loadProfile(db, workspaceId);
        if (!p.exists) return null;
        const prim = primaryOf(p.segments);
        return {
            keywords: p.keywords,
            icp: { summary: prim?.summary ?? "", titles: prim?.titles ?? [], industries: prim?.industries ?? [] },
            voice: p.default_voice ? voiceToLegacy(p.default_voice) : null,
            red_lines: p.profile.red_lines,
            has: { keywords: p.keywords.length > 0, icp: !!prim, voice: !!p.default_voice },
        };
    } catch (err) {
        if (profileTablesMissing(err)) return null;
        throw err;
    }
}

// ---------------------------------------------------------------------------
// legacy -> profile
// ---------------------------------------------------------------------------

export async function writeThroughFromContentAutomation(
    db: Db,
    a: { workspaceId: string; userId: string; keywords: string[]; icp: { summary: string; titles: string[]; industries: string[] }; voice: { voice_prompt: string; voice_tone: string; voice_audience: string; forbidden_words: string; post_style: string; post_format: string }; log?: any },
) {
    try {
        await commitChange(db, { workspaceId: a.workspaceId, userId: a.userId }, { note: "Saved in the content automation setup" }, async (tx) => {
            // keywords
            const kw = normalizeKeywords(a.keywords);
            await tx.execute(`DELETE FROM business_keywords WHERE workspace_id = ?`, [a.workspaceId]);
            for (let i = 0; i < kw.length; i++) await tx.execute(`INSERT IGNORE INTO business_keywords (workspace_id, keyword, position) VALUES (?, ?, ?)`, [a.workspaceId, kw[i], i]);
            // ICP -> the primary segment (the other fields of the segment are kept)
            const segments = (await loadProfile(tx, a.workspaceId)).segments;
            const prim = primaryOf(segments);
            const icp = { summary: a.icp.summary ?? "", titles: normalizeList(a.icp.titles), industries: normalizeList(a.icp.industries) };
            const icpSaysSomething = !!icp.summary.trim() || icp.titles.length > 0 || icp.industries.length > 0;
            if (prim) {
                await tx.execute(`UPDATE business_icp_segments SET summary = ?, titles = ?, industries = ? WHERE workspace_id = ? AND id = ?`, [
                    icp.summary.trim() || null, JSON.stringify(icp.titles), JSON.stringify(icp.industries), a.workspaceId, prim.id,
                ]);
            } else if (icpSaysSomething) {
                await tx.execute(
                    `INSERT INTO business_icp_segments (workspace_id, id, name, is_primary, summary, titles, industries, company_sizes, regions, pains, exclusions, position, created_by)
                     VALUES (?, ?, 'Primary', 1, ?, ?, ?, '[]', '[]', '[]', '[]', 0, ?)`,
                    [a.workspaceId, randomUUID(), icp.summary.trim() || null, JSON.stringify(icp.titles), JSON.stringify(icp.industries), a.userId],
                );
            }
            // voice -> the workspace default (example posts kept)
            const cur = (await loadProfile(tx, a.workspaceId)).default_voice ?? emptyVoice(null);
            await upsertVoice(
                tx, a.workspaceId, null,
                { ...cur, voice_prompt: a.voice.voice_prompt ?? "", tone: a.voice.voice_tone, post_style: a.voice.post_style, audience: a.voice.voice_audience ?? "", forbidden_words: stringToWords(a.voice.forbidden_words) },
                a.userId,
            );
        });
    } catch (err) {
        if (profileTablesMissing(err)) {
            a.log?.warn?.({ err: String((err as any)?.message) }, "[business-profile] tables missing, skipping the write-through");
            return;
        }
        throw err;
    }
}

// ---------------------------------------------------------------------------
// profile -> legacy
// ---------------------------------------------------------------------------

export async function syncLegacyFromProfile(db: Db, ctx: Pick<ProfileCtx, "workspaceId" | "userId" | "queues" | "log">, which: { keywords?: boolean; icp?: boolean; voice?: boolean; red_lines?: boolean }) {
    const ws = ctx.workspaceId;
    const p = await loadProfile(db, ws);
    const ca = await db.queryOne(`SELECT * FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [ws]);

    // voice: the active post_content_configs row follows the workspace default voice (this table is also read by post generation and the bot)
    if (which.voice && p.default_voice) {
        const v = voiceToLegacy(p.default_voice);
        const active = await db.queryOne(`SELECT id, post_format FROM post_content_configs WHERE workspace_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1`, [ws]);
        if (active) {
            await db.execute(
                `UPDATE post_content_configs SET voice_prompt = ?, voice_tone = ?, voice_audience = ?, forbidden_words = ?, post_style = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?`,
                [v.voice_prompt || null, v.voice_tone, v.voice_audience || null, v.forbidden_words || null, v.post_style, active.id, ws],
            );
        } else {
            const now = new Date();
            await db.execute(
                `INSERT INTO post_content_configs
                   (id, workspace_id, user_id, name, is_active, voice_prompt, voice_tone, voice_audience, post_format, post_style, forbidden_words, default_max_length, default_include_hashtags,
                    default_include_emoji, min_training_post_likes, max_training_posts_to_read, created_at, updated_at)
                 VALUES (?, ?, ?, 'default', 1, ?, ?, ?, ?, ?, ?, 3000, 1, 0, 300, 5, ?, ?)`,
                [randomUUID(), ws, ctx.userId, v.voice_prompt || null, v.voice_tone, v.voice_audience || null, v.post_format, v.post_style, v.forbidden_words || null, now, now],
            );
        }
    }

    if (!ca) return; // no Content Automation setup yet: nothing else follows the profile until the first save there

    if (which.icp) {
        const prim = primaryOf(p.segments);
        const icp = { summary: prim?.summary ?? "", titles: (prim?.titles ?? []).slice(0, 30), industries: (prim?.industries ?? []).slice(0, 30) };
        await db.execute(`UPDATE content_automation_settings SET icp = ? WHERE workspace_id = ?`, [JSON.stringify(icp), ws]);
    }

    if (which.keywords) {
        // no copies: the engines read the shared list themselves. The monitor only needs a nudge to look at the new list.
        await queueTrendRunAfterKeywordChange(db, ctx);
    }

    // the comment prompt follows voice, ICP and red lines when the setup says comments use the voice
    if ((which.voice || which.icp || which.red_lines) && Number(ca.comments_use_voice) === 1) {
        const feed = await db.query(`SELECT id FROM feed_automation_settings WHERE workspace_id = ?`, [ws]);
        if (feed.length > 0 && p.default_voice) {
            const prim = primaryOf(p.segments);
            const prompt = buildCommentPrompt({
                voice: voiceToLegacy(p.default_voice),
                icp: { summary: prim?.summary ?? "" },
                redLines: p.profile.red_lines,
            });
            await db.execute(`UPDATE feed_automation_settings SET ai_prompt = ?, updated_at = NOW() WHERE workspace_id = ?`, [prompt, ws]);
        }
    }
}

export { PROFILE_LIMITS };
