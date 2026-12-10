/**
 * Saving the LinkedIn posts that do well as style examples for the post writer (2026-11-20).
 *
 * `feed_training_posts` was read by the writer (loadTrainingPosts) and by the "pick example posts" setting, but nothing ever wrote to it, so
 * every post was written with no example of what works. Each feed automation run already downloads the account's feed with each post's text,
 * likes and comments; the ones with real engagement are kept here (no extra LinkedIn call). A post seen again refreshes its counts.
 */
import { execute } from "@plutomis/db";

/** Engagement (likes + comments + shares) a feed post needs to be kept. Niche feeds rarely reach hundreds of likes. */
export const STYLE_EXAMPLE_MIN_ENGAGEMENT = 100;

const NOT_A_STYLE_EXAMPLE = /^\s*(looking (for|to connect)|we.?re (hiring|expanding)|hiring\b|#hiring|copy my|comment ["“']?\w+["”']? (below|and))/i;

/** A post worth learning the writing from: not a request, a job post or comment bait, and long enough to have a structure. */
export function isStyleExample(content: unknown): boolean {
    const t = String(content ?? "");
    return t.trim().length >= 300 && !NOT_A_STYLE_EXAMPLE.test(t);
}

export interface FeedPostLike { post_id?: string; social_id?: string; urn?: string; author_name?: string; author_id?: string; profile_url?: string; content?: string; likes?: number; comments?: number; shares?: number }

/** Keeps the feed posts with real engagement. Returns how many were written. Never throws (it must not cost the feed run). */
export async function saveStyleExamples(workspaceId: string, accountId: string, posts: FeedPostLike[], log?: any): Promise<number> {
    if (!workspaceId || !Array.isArray(posts)) return 0;
    let saved = 0;
    for (const p of posts) {
        const key = String(p.post_id || p.social_id || p.urn || "");
        const likes = Number(p.likes || 0), comments = Number(p.comments || 0), shares = Number(p.shares || 0);
        const total = likes + comments + shares;
        if (!key || total < STYLE_EXAMPLE_MIN_ENGAGEMENT || !isStyleExample(p.content)) continue;
        try {
            const now = new Date();
            await execute(
                `INSERT INTO feed_training_posts (id, account_id, workspace_id, post_id, social_id, urn, author_name, author_id, profile_url, content, likes, comments, shares, total_engagement, collected_at, source, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'feed', ?)
                 ON DUPLICATE KEY UPDATE likes = VALUES(likes), comments = VALUES(comments), shares = VALUES(shares), total_engagement = VALUES(total_engagement), collected_at = VALUES(collected_at)`,
                [`${workspaceId}:${key}`.slice(0, 255), accountId, workspaceId, p.post_id ?? null, p.social_id ?? null, p.urn ?? null, (p.author_name ?? "").slice(0, 255) || null, p.author_id ?? null, p.profile_url ?? null, String(p.content).slice(0, 20000), likes, comments, shares, total, now, now],
            );
            saved++;
        } catch (err: any) {
            log?.warn?.({ err: String(err?.message ?? err) }, "[STYLE_EXAMPLES] could not save a feed post");
        }
    }
    return saved;
}
