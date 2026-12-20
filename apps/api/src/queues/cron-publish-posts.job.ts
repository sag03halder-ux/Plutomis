import { query, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { createLinkedInPost } from "../lib/unipile.js";
import { applyCronDelay } from "../lib/cron-delay.js";
import { fetchR2File } from "../lib/r2-fetch.js";
export const CRON_PUBLISH_POSTS_JOB = "cron:publish-posts";
const CLAIM_BATCH_SIZE = 10;
const ATTACHMENT_BUCKET_ID = "post-attachments";
function parseAttachmentFileIds(raw) {
    if (!raw)
        return [];
    if (Array.isArray(raw))
        return raw.map(String);
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
    }
    catch {
        return [];
    }
}
export async function runCronPublishPostsJob(db, actionQueue, log, options, deps) {
    log?.info("Running cron:publish-posts");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_PUBLISH] DRY RUN MODE - no changes will be made");
    }
    // Match v1's behaviour: randomise the start time so all crons for
    // many workspaces don't fire on the exact same wall-clock tick.
    // v1 used 10–40s for this cron; we keep that range to stay within
    // LinkedIn's typical request-rate tolerance for one workspace.
    if (!dryRun) {
        await applyCronDelay((msg) => log?.info(msg));
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_PUBLISH_MAX_WAITING_BACKLOG", 10);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:publish-posts — automation backlog at cap");
            return { success: true, skipped_backlog: true, published: 0, failed: 0, dry_run: dryRun };
        }
    }
    const now = new Date();
    // Pull due posts joined with the LinkedIn account so we have the Unipile
    // account id and account status in one round-trip. Only fetch posts that
    // are still `scheduled` (a parallel worker may have already moved one to
    // `publishing`).
    const duePosts = await query(`SELECT
       sp.id,
       sp.workspace_id,
       sp.linkedin_account_id,
       sp.user_id,
       sp.text,
       sp.external_link,
       sp.scheduled_time,
       sp.status,
       sp.attachments,
       la.account_id    AS unipile_account_id,
       la.status        AS account_status
     FROM scheduled_posts sp
     LEFT JOIN linkedin_accounts la
       ON (la.id = sp.linkedin_account_id) AND la.removed_at IS NULL
     WHERE sp.status = 'scheduled'
       AND sp.scheduled_time <= ?
     ORDER BY sp.scheduled_time ASC
     LIMIT ?`, [now, CLAIM_BATCH_SIZE]);
    if (!duePosts.length) {
        return { success: true, published: 0, failed: 0, total: 0, dry_run: dryRun };
    }
    const results = {
        published: 0,
        failed: 0,
        total: duePosts.length,
        details: [],
        dry_run: dryRun,
    };
    for (const post of duePosts) {
        // Atomic claim — only one worker can flip `scheduled` -> `publishing`.
        // If 0 rows updated, another worker already grabbed it; skip.
        const claim = await execute(`UPDATE scheduled_posts
          SET status = 'publishing', updated_at = ?
        WHERE id = ? AND status = 'scheduled'`, [new Date(), post.id]);
        if (claim.affectedRows === 0) {
            log?.debug({ post_id: post.id }, "[CRON_PUBLISH] already claimed by another worker, skipping");
            continue;
        }
        if (dryRun) {
            results.details.push({
                post_id: post.id,
                action: "would_publish",
                unipile_account_id: post.unipile_account_id,
            });
            results.published++;
            // Roll back the claim so a re-run after dry-run exit doesn't leave it
            // stuck in `publishing`.
            await execute(`UPDATE scheduled_posts SET status = 'scheduled', updated_at = ? WHERE id = ?`, [new Date(), post.id]);
            continue;
        }
        // ---- Pre-flight: account must be present, active, and have a Unipile id ----
        if (!post.unipile_account_id) {
            const err = "This LinkedIn account is not fully connected. Reconnect it and try again.";
            log?.error({ post_id: post.id, linkedin_account_id: post.linkedin_account_id }, err);
            await markFailed(db, post.id, err);
            results.failed++;
            results.details.push({ post_id: post.id, action: "failed", error: err });
            continue;
        }
        if (post.account_status && post.account_status !== "active") {
            const err = `LinkedIn account is ${post.account_status}, not active`;
            log?.error({ post_id: post.id, account_status: post.account_status }, err);
            await markFailed(db, post.id, err);
            results.failed++;
            results.details.push({ post_id: post.id, action: "failed", error: err });
            continue;
        }
        if (!post.text || !post.text.trim()) {
            const err = "Post has empty text — refusing to publish";
            log?.error({ post_id: post.id }, err);
            await markFailed(db, post.id, err);
            results.failed++;
            results.details.push({ post_id: post.id, action: "failed", error: err });
            continue;
        }
        // ---- Resolve attachments: pull bytes from R2 so we can stream
        //      them straight into the Unipile multipart request. A post never
        //      goes out without an image it was scheduled with: if one cannot
        //      be read, the post fails with a reason the user can see.
        const attachmentFileIds = parseAttachmentFileIds(post.attachments);
        const attachmentsForUnipile = [];
        const missingAttachments: string[] = [];
        if (attachmentFileIds.length > 0) {
            const r2 = deps?.fastify?.r2 ?? null;
            for (const fileId of attachmentFileIds) {
                const fetched = await fetchR2File(r2, ATTACHMENT_BUCKET_ID, fileId).catch(() => null);
                if (fetched) {
                    attachmentsForUnipile.push({
                        buffer: fetched.buffer,
                        filename: fetched.filename,
                        contentType: fetched.contentType,
                    });
                }
                else {
                    missingAttachments.push(fileId);
                }
            }
        }
        if (missingAttachments.length > 0) {
            const err = `Could not load ${missingAttachments.length === 1 ? "an image" : `${missingAttachments.length} images`} for this post, so it was not published. Edit the post to attach the image again, then reschedule it.`;
            log?.error({ post_id: post.id, missing: missingAttachments }, "[CRON_PUBLISH] attachment(s) could not be read from R2; not publishing");
            await markFailed(db, post.id, err);
            results.failed++;
            results.details.push({ post_id: post.id, action: "failed", error: err });
            continue;
        }
        // ---- Call Unipile ----
        log?.info({
            post_id: post.id,
            workspace_id: post.workspace_id,
            unipile_account_id: post.unipile_account_id,
            text_length: post.text.length,
            has_external_link: !!post.external_link,
            attachment_count: attachmentsForUnipile.length,
        }, "[CRON_PUBLISH] Publishing to LinkedIn");
        const result = await createLinkedInPost({
            account_id: post.unipile_account_id,
            text: post.text,
            external_link: post.external_link,
            attachments: attachmentsForUnipile,
        });
        if (!result.ok) {
            log?.error({ post_id: post.id, status: result.status, error: result.error, body: result.body }, "[CRON_PUBLISH] Unipile rejected the post");
            await markFailed(db, post.id, result.error);
            results.failed++;
            results.details.push({
                post_id: post.id,
                action: "failed",
                status: result.status,
                error: result.error,
            });
            continue;
        }
        // ---- Success: mark published + record the LinkedIn social_id ----
        await execute(`UPDATE scheduled_posts
          SET status = 'published',
              published_at = ?,
              unipile_post_id = ?,
              error_message = NULL,
              updated_at = ?
        WHERE id = ?`, [new Date(), result.social_id || result.id, new Date(), post.id]);
        log?.info({
            post_id: post.id,
            unipile_post_id: result.social_id || result.id,
        }, "[CRON_PUBLISH] Published");
        results.published++;
        results.details.push({
            post_id: post.id,
            action: "published",
            unipile_post_id: result.social_id || result.id,
        });
    }
    log?.info(results, "cron:publish-posts completed");
    return { success: true, ...results };
}
async function markFailed(db, postId, errorMessage) {
    // Truncate so we fit the VARCHAR(2000) column.
    const truncated = errorMessage.length > 1900 ? errorMessage.slice(0, 1900) + "..." : errorMessage;
    await execute(`UPDATE scheduled_posts
        SET status = 'failed',
            error_message = ?,
            updated_at = ?
      WHERE id = ?`, [truncated, new Date(), postId]);
}
