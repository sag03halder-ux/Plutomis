import { execute, queryOne } from "@plutomis/db";
import { getUnipileConfig, unipileFetch } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { plainUpstreamMessage } from "../lib/provider-errors.js";
export async function commentOnPost(_db, input, log) {
    const { post_url, account_id, text, comment_id, lead_id } = input;
    if (!post_url) {
        return { success: false, error: "post_url is required" };
    }
    if (!account_id) {
        return { success: false, error: "account_id is required" };
    }
    if (!text) {
        return { success: false, error: "text is required" };
    }
    // Resolve caller's account_id (DB UUID or Unipile ID) to the Unipile-hosted account id.
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, input.workspace_id);
    let resolvedPostId = post_url;
    try {
        const { apiUrl } = getUnipileConfig();
        const retrieveUrl = `${apiUrl}/api/v1/posts/${encodeURIComponent(post_url)}?account_id=${encodeURIComponent(unipileAccountId)}`;
        log.info({ post_url, retrieveUrl }, "[COMMENT] Resolving post via Unipile to get social_id");
        const postData = await unipileFetch(retrieveUrl, {
            method: "GET",
            headers: { accept: "application/json" },
        });
        resolvedPostId = postData.social_id || postData.id || post_url;
        log.info({ originalPostUrl: post_url, resolvedPostId }, "[COMMENT] Post ID resolved");
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err: message, post_url }, "[COMMENT] Could not resolve post — using original post_url as ID");
    }
    const commentPayload = {
        account_id: unipileAccountId,
        text,
    };
    if (comment_id) {
        commentPayload.comment_id = comment_id;
    }
    let result;
    try {
        result = await unipileFetch(`/api/v1/posts/${encodeURIComponent(resolvedPostId)}/comments`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(commentPayload),
        });
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.error({ err: message, post_url, resolvedPostId }, "[COMMENT] Failed to comment on post");
        return { success: false, error: plainUpstreamMessage(err) };
    }
    if (lead_id) {
        const lead = await queryOne("SELECT * FROM leads WHERE id = ?", [lead_id]);
        if (lead) {
            // leads has no last_action_at column, so updated_at carries the touch.
            await execute("UPDATE leads SET updated_at = ? WHERE id = ?", [new Date(), lead_id]);
            log.info({ lead_id, post_url }, "[COMMENT] Post commented and lead updated");
        }
    }
    return {
        success: true,
        post_url,
        account_id: unipileAccountId,
        text,
        resolved_post_id: resolvedPostId,
        result,
    };
}
