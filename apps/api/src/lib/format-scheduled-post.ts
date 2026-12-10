function toIso(value) {
    if (!value)
        return null;
    return value instanceof Date ? value.toISOString() : String(value);
}
/** Appwrite-era snake_case shape expected by v2 agency-site pages. */
export function formatScheduledPostForLegacy(post) {
    const createdAt = toIso(post.created_at);
    const updatedAt = toIso(post.updated_at);
    const scheduledTime = toIso(post.scheduled_time);
    const publishedAt = toIso(post.published_at);
    return {
        id: post.id,
        $id: post.id,
        workspace_id: post.workspace_id,
        linkedin_account_id: post.linkedin_account_id,
        user_id: post.user_id,
        text: post.text,
        external_link: post.external_link,
        scheduled_time: scheduledTime,
        timezone: post.timezone ?? "UTC",
        status: post.status ?? "draft",
        published_at: publishedAt,
        unipile_post_id: post.unipile_post_id,
        error_message: post.error_message,
        attachments: post.attachments,
        created_at: createdAt,
        updated_at: updatedAt,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
    };
}
