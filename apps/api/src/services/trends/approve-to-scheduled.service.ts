import { queryOne, execute } from "@plutomis/db";
import { randomUUID } from "node:crypto";
// ---------------------------------------------------------------------------
// HTML → plain text (reverse of the TipTap paragraph renderer)
// LinkedIn needs \n\n between paragraphs; HTML corrupts spacing on publish.
// ---------------------------------------------------------------------------
export function htmlToPlainText(html) {
    if (!html)
        return "";
    return html
        // Replace <p>...</p> blocks with text + \n\n
        .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => {
        return inner.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "").trim() + "\n\n";
    })
        // Clean up remaining <br> tags
        .replace(/<br\s*\/?>/gi, "\n")
        // Remove all remaining HTML tags
        .replace(/<[^>]+>/g, "")
        // Normalize excessive newlines
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
export async function approveGeneratedPost(db, log, args) {
    // 1. Load the generated post
    const gen = await queryOne(`SELECT * FROM generated_posts WHERE id = ? AND workspace_id = ? LIMIT 1`, [args.input.generated_post_id, args.workspace_id]);
    if (!gen)
        return { ok: false, reason: "generated_post_not_found" };
    if (gen.status !== "review" && gen.status !== "draft") {
        return { ok: false, reason: `cannot_approve_from_status_${gen.status}` };
    }
    // 2. Verify LinkedIn account is valid and belongs to this workspace
    const account = await queryOne(`SELECT id, workspace_id, status FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, [args.input.linkedin_account_id]);
    if (!account)
        return { ok: false, reason: "linkedin_account_not_found" };
    if (account.workspace_id && account.workspace_id !== args.workspace_id) {
        return { ok: false, reason: "linkedin_account_workspace_mismatch" };
    }
    if (account.status && account.status !== "active") {
        return { ok: false, reason: "linkedin_account_not_active" };
    }
    // 3. Insert into scheduled_posts (column names verified against live schema)
    const scheduledId = randomUUID();
    const now = new Date();
    await execute(`INSERT INTO scheduled_posts
       (id, workspace_id, linkedin_account_id, user_id, text, external_link,
        scheduled_time, timezone, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`, [
        scheduledId,
        args.workspace_id,
        args.input.linkedin_account_id,
        args.user_id,
        // Always store plain text in scheduled_posts — LinkedIn needs \n\n between
        // paragraphs. HTML from TipTap edits collapses to unspaced text on publish.
        htmlToPlainText(gen.content ?? ""),
        args.input.external_link ?? null,
        args.input.scheduled_for,
        args.input.timezone ?? "UTC",
        now,
        now,
    ]);
    // 4. Update generated_posts status
    await execute(`UPDATE generated_posts
       SET status = 'scheduled', scheduled_post_id = ?, scheduled_for = ?,
           linkedin_account_id = ?, updated_at = ?
     WHERE id = ?`, [
        scheduledId,
        args.input.scheduled_for,
        args.input.linkedin_account_id,
        now,
        gen.id,
    ]);
    // 5. Bump template use_count
    if (gen.template_id) {
        await execute(`UPDATE post_templates SET use_count = use_count + 1, updated_at = NOW(3) WHERE id = ?`, [gen.template_id]);
    }
    // 6. History entry
    await execute(`INSERT INTO post_generation_history
       (id, workspace_id, generated_post_id, trend_id, template_id, action,
        previous_status, new_status, metadata, created_at)
     VALUES (?, ?, ?, ?, ?, 'approved', ?, 'scheduled', ?, NOW(3))`, [
        randomUUID(),
        args.workspace_id,
        gen.id,
        gen.trend_id,
        gen.template_id,
        gen.status,
        JSON.stringify({ scheduled_post_id: scheduledId, scheduled_for: args.input.scheduled_for.toISOString() }),
    ]);
    log.info({ scheduled_post_id: scheduledId, generated_post_id: gen.id }, "[approveGeneratedPost] scheduled");
    return { ok: true, scheduled_post_id: scheduledId };
}
