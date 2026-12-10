import { queryOne, execute } from "@plutomis/db";
import { unipileFetch } from "../lib/unipile.js";
import { ignoredLeadSkip, isIgnoredLead } from "../lib/lead-ignore.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
async function fetchLatestOriginalPost(profileId, accountId, log) {
    const response = await unipileFetch(`/api/v1/users/${profileId}/posts?limit=100&account_id=${accountId}`, {
        method: "GET",
        headers: { accept: "application/json" },
    });
    const items = response.items ?? [];
    for (const post of items) {
        const authorId = post.author?.id;
        if (authorId === profileId && !post.is_repost) {
            const postId = post.social_id ?? post.id ?? "";
            if (postId) {
                return { postId, postText: post.text ?? "" };
            }
        }
    }
    return null;
}
export async function reactToPost(_db, input, log) {
    const { lead_id, profile_id, account_id, post_url, reaction_type = "like" } = input;
    // Resolve caller's account_id (DB UUID or Unipile ID) to Unipile's hosted account id.
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, input.workspace_id);
    if (lead_id) {
        const lead = await queryOne("SELECT id, status FROM leads WHERE id = ?", [lead_id]);
        if (!lead) {
            return { success: false, error: "Lead not found", lead_id };
        }
        if (isIgnoredLead(lead))
            return ignoredLeadSkip(lead_id);
    }
    let resolvedPostId = null;
    let resolvedPostUrl = post_url ?? null;
    if (!resolvedPostUrl) {
        if (!profile_id) {
            return { success: false, error: "Either post_url or profile_id is required" };
        }
        log.info({ lead_id, profile_id }, "[REACT] Fetching latest original post from profile");
        const postResult = await fetchLatestOriginalPost(profile_id, unipileAccountId, log);
        if (!postResult) {
            // LinkedIn answered and the person has no post of their own: there is nothing to react to, so the reaction step is DONE (the
            // endorsement, which waits for it, can follow). It used to stay "not reacted": that lead was then always the most overdue one,
            // was tried again on every tick and blocked every other lead of the campaign from getting a reaction. A failed lookup throws
            // instead (unipileFetch), so a temporary error is still retried.
            log.info({ lead_id, profile_id }, "[REACT] No original posts found — reaction step marked done, nothing to react to");
            if (lead_id) {
                await execute("UPDATE leads SET post_reacted = ?, updated_at = ? WHERE id = ?", [true, new Date(), lead_id]);
            }
            return {
                success: true,
                action_taken: false,
                lead_id,
                message: "No original posts found for this lead",
            };
        }
        resolvedPostId = postResult.postId;
        log.info({ lead_id, postId: resolvedPostId, postText: postResult.postText?.substring(0, 80) }, "[REACT] Found latest original post");
    }
    else {
        const urlParts = resolvedPostUrl.split("/");
        const lastSegment = urlParts[urlParts.length - 1];
        const secondLastSegment = urlParts[urlParts.length - 2];
        resolvedPostId = secondLastSegment === "activity" ? lastSegment : null;
    }
    const payload = {
        account_id: unipileAccountId,
        post_id: resolvedPostId,
        reaction_type: reaction_type,
    };
    if (profile_id) {
        payload.profile_id = profile_id;
    }
    try {
        const result = await unipileFetch("/api/v1/posts/reaction", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
        });
        if (lead_id) {
            await execute("UPDATE leads SET post_reacted = ?, profile_url = ?, updated_at = ? WHERE id = ?", [
                true,
                resolvedPostId
                    ? `https://www.linkedin.com/posts/activity-${resolvedPostId}`
                    : null,
                new Date(),
                lead_id,
            ]);
        }
        log.info({ lead_id, post_id: resolvedPostId, reaction_type }, "[REACT] Successfully reacted to post");
        return {
            success: true,
            action_taken: true,
            lead_id,
            post_id: resolvedPostId,
            reaction_type,
            result,
        };
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const statusCode = err.statusCode;
        if (statusCode === 422) {
            const isUnavailable = message.includes("invalid_recipient") ||
                message.includes("locked") ||
                message.includes("cannot be reached");
            if (isUnavailable && profile_id) {
                log.warn({ lead_id, profile_id }, "[REACT] Profile unavailable — marking lead");
                if (lead_id) {
                    await execute("UPDATE leads SET status = ?, notes = ?, updated_at = ? WHERE id = ?", ["unavailable", "Profile is locked or unreachable on LinkedIn", new Date(), lead_id]);
                }
                return {
                    success: false,
                    skipped: true,
                    skip_reason: "profile_unavailable",
                    lead_id,
                    error: message,
                };
            }
        }
        log.error({ lead_id, post_id: resolvedPostId, error: message }, "[REACT] Failed to react to post");
        return { success: false, error: message, lead_id };
    }
}
export async function reactToLatestPost(_db, input, log) {
    return reactToPost(_db, { ...input, reaction_type: "like" }, log);
}
