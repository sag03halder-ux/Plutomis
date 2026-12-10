import { execute, queryOne, query } from "@plutomis/db";
export async function deleteEmailAccount(_db, input, log) {
    const { id, workspace_id } = input;
    if (!id) {
        return { success: false, error: "id is required" };
    }
    // FIXED: Added workspace ownership check (matching v1 behavior)
    const existing = await queryOne("SELECT id, workspace_id, email_address FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspace_id]);
    if (!existing) {
        return { success: false, error: "Email account not found" };
    }
    // FIXED: Added campaign dependency check (matching v1 behavior)
    // Check if account is used by any active campaigns with enable_email = true
    const activeCampaigns = await query(`SELECT id, name FROM campaigns 
     WHERE workspace_id = ? AND enable_email = 1 AND email_account_id = ?`, [workspace_id, id]);
    if (activeCampaigns.length > 0) {
        return {
            success: false,
            error: `Cannot delete account: ${activeCampaigns.length} active campaign(s) are using this email account`,
            campaigns: activeCampaigns.map((c) => ({
                id: c.id,
                name: c.name,
            })),
        };
    }
    await execute("DELETE FROM email_accounts WHERE id = ?", [id]);
    log.info({ id, workspace_id }, "Email account deleted");
    return {
        success: true,
        id: id,
        message: `Email account ${existing.email_address || id} deleted successfully`,
    };
}
