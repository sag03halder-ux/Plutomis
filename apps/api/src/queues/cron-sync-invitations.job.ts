import { query, queryOne, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { importIncomingInvitations } from "../services/import-invitations.service.js";
export const CRON_SYNC_INVITATIONS_JOB = "cron:sync-invitations";
export async function runCronSyncInvitationsJob(db, actionQueue, log, options) {
    log?.info("Running cron:sync-invitations");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_SYNC_INVITATIONS] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_SYNC_INVITATIONS_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:sync-invitations — automation backlog at cap");
            return { success: true, skipped_backlog: true, processed: 0, dry_run: dryRun };
        }
    }
    const invitationSheets = await query(`SELECT * FROM lead_sheets WHERE source_type = ?`, ["incoming_invitations"]);
    if (invitationSheets.length === 0) {
        return { success: true, message: "No incoming invitation lead sheets to sync", processed: 0, dry_run: dryRun };
    }
    const results = {
        processed: 0,
        successful: 0,
        failed: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const leadSheet of invitationSheets) {
        try {
            if (!leadSheet.linkedin_account_id) {
                results.failed++;
                results.details.push({
                    lead_sheet_id: leadSheet.id,
                    lead_sheet_name: leadSheet.name,
                    success: false,
                    error: "No linkedin_account_id",
                });
                continue;
            }
            const linkedInAccount = await queryOne(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, [leadSheet.linkedin_account_id]);
            if (!linkedInAccount) {
                const workspaceAccounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND status = ?) LIMIT 2`, [leadSheet.workspace_id ?? "", "active"]);
                if (workspaceAccounts.length === 1) {
                    if (dryRun) {
                        results.details.push({
                            lead_sheet_id: leadSheet.id,
                            action: "would_update_linkedin_account_id",
                            new_account_id: workspaceAccounts[0].id,
                        });
                    }
                    else {
                        await execute(`UPDATE lead_sheets SET linkedin_account_id = ? WHERE id = ?`, [workspaceAccounts[0].id, leadSheet.id]);
                    }
                    continue;
                }
                else {
                    results.failed++;
                    results.details.push({
                        lead_sheet_id: leadSheet.id,
                        success: false,
                        error: "Account not found or multiple accounts in workspace",
                    });
                    continue;
                }
            }
            else if (linkedInAccount.status !== "active") {
                results.failed++;
                results.details.push({
                    lead_sheet_id: leadSheet.id,
                    success: false,
                    error: "Account not active",
                });
                continue;
            }
            // Prefer the Unipile-hosted account_id over the DB UUID. Fail loud if missing
            // so we don't accidentally send the DB UUID to Unipile (would 404).
            const accountId = linkedInAccount.account_id;
            if (!accountId) {
                results.details.push({
                    lead_sheet_id: leadSheet.id,
                    success: false,
                    error: `LinkedIn account ${linkedInAccount.id} has no Unipile account_id — re-connect required`,
                });
                continue;
            }
            if (dryRun) {
                results.details.push({
                    lead_sheet_id: leadSheet.id,
                    lead_sheet_name: leadSheet.name,
                    action: "would_import_incoming_invitations",
                });
                results.successful++;
                results.processed++;
                continue;
            }
            const importResult = await importIncomingInvitations(db, {
                lead_sheet_id: leadSheet.id,
                account_id: accountId,
            }, log);
            if (importResult.success) {
                results.successful++;
                results.processed++;
                results.details.push({
                    lead_sheet_id: leadSheet.id,
                    lead_sheet_name: leadSheet.name,
                    success: true,
                    imported_count: importResult.imported_count,
                });
            }
            else {
                results.failed++;
                results.details.push({
                    lead_sheet_id: leadSheet.id,
                    success: false,
                    error: importResult.error,
                });
            }
        }
        catch (error) {
            const err = error;
            log?.error({ lead_sheet_id: leadSheet.id, error: err.message }, "[CRON_SYNC_INVITATIONS] Failed");
            log?.error(err.stack);
            results.failed++;
            results.details.push({
                lead_sheet_id: leadSheet.id,
                success: false,
                error: err.message,
            });
        }
    }
    log?.info({ successful: results.successful, failed: results.failed }, "cron:sync-invitations completed");
    return {
        success: true,
        message: `Synced ${results.successful} lead sheets, ${results.failed} failed`,
        ...results,
    };
}
