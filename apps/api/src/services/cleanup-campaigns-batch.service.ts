import { queryOne, execute } from "@plutomis/db";
export async function runCleanupCampaignBatchAction(db, data, log) {
    const account = await queryOne(`SELECT id FROM linkedin_accounts WHERE id = ? LIMIT 1`, [data.linkedin_account_id]);
    if (account) {
        return { paused: false, reason: "account_exists" };
    }
    try {
        // campaigns has no end_date column; updated_at records when the campaign was paused.
        await execute(`UPDATE campaigns SET status = ?, linkedin_account_id = NULL, updated_at = ? WHERE id = ?`, ["paused", new Date(), data.campaign_id]);
        log?.info({ campaign_id: data.campaign_id }, "[ACTION_CLEANUP_CAMPAIGN] Paused orphaned campaign");
        return { paused: true };
    }
    catch (error) {
        const err = error;
        log?.error({ campaign_id: data.campaign_id, error: err.message }, "[ACTION_CLEANUP_CAMPAIGN] Failed to pause");
        return { paused: false, reason: err.message };
    }
}
