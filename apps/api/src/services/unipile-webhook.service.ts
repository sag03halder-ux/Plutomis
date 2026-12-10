import { promises as fs } from "node:fs";
import { markInviteConnected, markInviteRefused } from "./linkedin-connect-invites.service.js";
import path from "node:path";
import { query, queryOne, execute } from "@plutomis/db";
import { unipileFetch } from "../lib/unipile.js";
import { classifyLinkedInAccount } from "../lib/linkedin-account-type.js";
import { userCanAccessWorkspace } from "../middleware/workspace-guard.js";
import { REVIVE_SET_SQL, carryTodayCounters, markAliasesReplacedNow, recordAccountAlias, retireLinkedInAccounts } from "../lib/linkedin-account-lifecycle.js";
import { repairChatIdsAfterReconnect } from "../lib/linkedin-chat-repair.js";
import { connectRefusalOf, deleteSupersededUnipileAccounts, gateLinkedInConnect, refuseConnectInOtherWorkspace } from "../lib/linkedin-identity-claims.js";
// ---------------------------------------------------------------------------
// Persistent file-based webhook log — saves every webhook event to disk so we
// have a durable record independent of pino/loki/terminal output.
// Toggle via env var UNIPILE_WEBHOOK_LOG_FILE (defaults to ./logs/unipile-webhook.log).
// ---------------------------------------------------------------------------
/** workspace_id of the placeholder linkedin_accounts row made before the account is finished (not a real workspace). */
const PENDING_WORKSPACE_ID = "pending-workspace";
async function appendWebhookLog(entry) {
    const file = process.env.UNIPILE_WEBHOOK_LOG_FILE || path.join(process.cwd(), "logs", "unipile-webhook.log");
    try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.appendFile(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n", "utf8");
    }
    catch (err) {
        // Don't let logging failure crash the webhook handler
        // eslint-disable-next-line no-console
        console.error("[unipile-webhook] failed to persist log:", err);
    }
}
export async function handleUnipileWebhook(_db, payload, log) {
    const handlerStartedAt = new Date().toISOString();
    log.info({ event: "handleUnipileWebhook.start", payload }, "[UNIPILE_WEBHOOK] handler entered with payload");
    await appendWebhookLog({ event: "handleUnipileWebhook.start", payload });
    if (payload.action === "create_from_callback") {
        const { account_id, user_id, workspace_id } = payload;
        log.info({ account_id, user_id, workspace_id }, "[UNIPILE_WEBHOOK] action=create_from_callback → createLinkedInAccountFromUnipile");
        await appendWebhookLog({ event: "create_from_callback", account_id, user_id, workspace_id });
        if (!account_id || !user_id || !workspace_id) {
            const errMsg = "Missing account_id, user_id, or workspace_id";
            log.error({ payload }, `[UNIPILE_WEBHOOK] ❌ ${errMsg}`);
            await appendWebhookLog({ event: "error", errMsg, payload });
            throw new Error(errMsg);
        }
        await createLinkedInAccountFromUnipile(_db, account_id, user_id, workspace_id, log);
        log.info({ account_id, user_id, workspace_id, handlerStartedAt }, "[UNIPILE_WEBHOOK] ✅ account created via create_from_callback");
        await appendWebhookLog({ event: "success", flow: "create_from_callback", account_id, user_id, workspace_id });
        return { message: "Account created successfully from callback." };
    }
    if (payload.AccountStatus) {
        const { account_id, message } = payload.AccountStatus;
        log.info({ account_id, message }, "[UNIPILE_WEBHOOK] AccountStatus payload");
        await appendWebhookLog({ event: "AccountStatus", account_id, message });
        if (message === "CREATION_SUCCESS") {
            log.info({ account_id }, "[UNIPILE_WEBHOOK] AccountStatus CREATION_SUCCESS (acknowledged, no DB write)");
            return { message: "Account creation acknowledged (handled via callback)." };
        }
        if (message === "DELETED") {
            // an id that a live account REPLACED (a reconnect; we delete the old Unipile account ourselves) never removes that account
            if (await isReplacedIdOfLiveAccount(account_id)) {
                log.warn({ account_id }, "[UNIPILE_WEBHOOK] DELETED for a Unipile id the account already replaced: the account stays");
                await appendWebhookLog({ event: "deleted_replaced_id_ignored", account_id });
                return { message: "Replaced Unipile id deleted; the account stays." };
            }
            log.info({ account_id }, "[UNIPILE_WEBHOOK] AccountStatus DELETED → DELETE linkedin_accounts");
            await retireLinkedInAccounts({ unipileAccountId: account_id }, "unipile_deleted", log);
            await appendWebhookLog({ event: "deleted", account_id });
            return { message: "Account deleted." };
        }
        if (message === "CONNECTING" || message === "OK") {
            await handleAccountStatusUpdate(account_id, message, log);
            return { message: `Account status updated to ${message.toLowerCase()}.` };
        }
        if (message === "SYNC_SUCCESS" || message === "STOPPED") {
            log.info({ account_id, message }, "[UNIPILE_WEBHOOK] SYNC_SUCCESS/STOPPED - ignoring, no status change");
            return { message: `${message} acknowledged, no status change.` };
        }
    }
    const { status, account_id: status_account_id, name: combinedId } = payload;
    if (status === "CREATION_SUCCESS" && status_account_id && combinedId) {
        const [primary_user_id, primary_workspace_id] = combinedId.split("|");
        log.info({ status_account_id, combinedId, primary_user_id, primary_workspace_id }, "[UNIPILE_WEBHOOK] CREATION_SUCCESS + combinedId → createLinkedInAccountFromUnipile");
        await appendWebhookLog({
            event: "creations_success_combined_id",
            status_account_id,
            combinedId,
            primary_user_id,
            primary_workspace_id,
        });
        if (primary_user_id && primary_workspace_id) {
            try {
                await createLinkedInAccountFromUnipile(_db, status_account_id, primary_user_id, primary_workspace_id, log);
                // a connect link (migration 199): the third segment names the invite, which is now used
                await markInviteConnected(combinedId, status_account_id, log);
            }
            catch (err) {
                // a refused connect is final (the new Unipile account is already deleted): answer 200 so Unipile does not retry
                const refusal = connectRefusalOf(err);
                if (refusal) await markInviteRefused(combinedId, refusal.code, log);
                if (refusal) return { message: refusal.code === "linkedin_in_other_workspace" ? "Account not created: the LinkedIn account is already connected in another workspace." : "Account not created: the LinkedIn account belongs to a different Plutomis account." };
                throw err;
            }
            log.info({ status_account_id, primary_user_id, primary_workspace_id }, "[UNIPILE_WEBHOOK] ✅ account created via CREATION_SUCCESS legacy webhook");
            await appendWebhookLog({
                event: "success",
                flow: "creations_success_combined_id",
                status_account_id,
                primary_user_id,
                primary_workspace_id,
            });
            return { message: "Account created successfully from legacy webhook." };
        }
        log.warn({ combinedId }, "[UNIPILE_WEBHOOK] CREATION_SUCCESS but combinedId could not be split on '|'");
    }
    log.warn({ payload }, "[UNIPILE_WEBHOOK] Unhandled payload — no action taken");
    await appendWebhookLog({ event: "unhandled", payload });
    return { message: "Webhook received." };
}
/** True when this Unipile id is recorded as a replaced (alias) id of a live account: deleting it at Unipile is the reconnect's own cleanup. */
export async function isReplacedIdOfLiveAccount(unipileAccountId: string | null | undefined): Promise<boolean> {
    if (!unipileAccountId) return false;
    const alias = await queryOne(`SELECT account_row_id FROM linkedin_account_aliases WHERE unipile_account_id = ? LIMIT 1`, [unipileAccountId]);
    if (!alias) return false;
    // lifecycle: only a LIVE row is protected; a removed row has nothing to keep
    const live = await queryOne(`SELECT id FROM linkedin_accounts WHERE id = ? AND removed_at IS NULL LIMIT 1`, [alias.account_row_id]);
    return !!live;
}
async function handleAccountStatusUpdate(accountId, status, log) {
    await appendWebhookLog({
        event: "handleAccountStatusUpdate.start",
        accountId,
        status,
    });
    let existingAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ?)", [accountId]);
    if (!existingAccount) {
        log.info({ accountId }, "[UNIPILE_WEBHOOK] Account not found by account_id, fetching from Unipile to lookup by provider_id");
        try {
            const accountDetails = await unipileFetch(`/api/v1/accounts/${accountId}`);
            const linkedinUserId = accountDetails.connection_params?.im;
            const providerId = linkedinUserId?.id;
            if (providerId) {
                existingAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (provider_id = ?)", [providerId]);
                if (existingAccount) {
                    log.info({ accountId, providerId, existingId: existingAccount.id }, "[UNIPILE_WEBHOOK] Found account by provider_id after account_id miss");
                    await appendWebhookLog({
                        event: "found_by_provider_id",
                        accountId,
                        providerId,
                        existingId: existingAccount.id,
                    });
                    // a NEW Unipile account of a person this row already has (a reconnect): the connect callback switches the row to the new id,
                    // checks the identity claim and cleans up. Refreshing here would work on the row's OLD id, so leave the row alone.
                    log.info({ accountId, existingId: existingAccount.id }, "[UNIPILE_WEBHOOK] status notice for a new Unipile id of a known account: left to the connect callback");
                    return;
                }
                else {
                    log.info({ accountId, providerId }, "[UNIPILE_WEBHOOK] Account not found by provider_id either — will create placeholder");
                    await appendWebhookLog({
                        event: "not_found_by_provider_id",
                        accountId,
                        providerId,
                    });
                }
            }
            else {
                log.warn({ accountId, accountDetails }, "[UNIPILE_WEBHOOK] No provider_id in account details for CONNECTING/OK");
            }
        }
        catch (e) {
            const errMsg = e instanceof Error ? e.message : String(e);
            log.error({ err: e, accountId }, `[UNIPILE_WEBHOOK] Failed to fetch account details for provider_id lookup: ${errMsg}`);
        }
    }
    if (!existingAccount) {
        log.warn({ accountId }, "[UNIPILE_WEBHOOK] CONNECTING/OK for unknown account — creating placeholder");
        const newId = crypto.randomUUID();
        // workspace_id, provider_id, user_id, account_name are NOT NULL — use placeholder until full sync
        await execute(`INSERT INTO linkedin_accounts (id, account_id, workspace_id, provider_id, user_id, account_name, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            newId,
            accountId,
            PENDING_WORKSPACE_ID,
            "pending-provider",
            "pending-user",
            `placeholder-${accountId}`,
            status === "OK" ? "active" : "connecting",
            new Date(),
            new Date(),
        ]);
        await appendWebhookLog({
            event: "placeholder_created",
            id: newId,
            accountId,
            status,
        });
        return;
    }
    const isAlreadyActive = existingAccount.status === "active";
    const newStatus = status === "OK" ? "active" : "connecting";
    if (isAlreadyActive && status === "CONNECTING") {
        log.info({ accountId, currentStatus: existingAccount.status }, "[UNIPILE_WEBHOOK] Account is already active — CONNECTING webhook ignored to prevent flapping");
        await appendWebhookLog({
            event: "connect_ignored_for_active",
            accountId,
            currentStatus: existingAccount.status,
            message: status,
        });
        return;
    }
    await refreshAccountDetails(existingAccount, newStatus, log);
}
async function refreshAccountDetails(account, newStatus, log) {
    if (!account.account_id) {
        log.warn({ id: account.id }, "[UNIPILE_WEBHOOK] refreshAccountDetails called without account_id, skipping");
        return;
    }
    try {
        const accountDetails = await unipileFetch(`/api/v1/accounts/${account.account_id}`);
        const linkedinUserId = accountDetails.connection_params?.im;
        const providerId = linkedinUserId?.id || account.provider_id;
        let userProfileData = null;
        if (providerId) {
            try {
                userProfileData = await unipileFetch(`/api/v1/users/${providerId}?account_id=${account.account_id}&linkedin_sections=experience`);
                log.info("[WEBHOOK] User profile data re-fetched for refresh.");
            }
            catch (e) {
                const errMsg = e instanceof Error ? e.message : String(e);
                log.warn({ err: e, providerId }, "[WEBHOOK] Profile refresh failed — continuing with existing data");
            }
        }
        const imUsername = linkedinUserId?.username;
        const fallbackName = imUsername || accountDetails.name || null;
        const fallbackFirstName = fallbackName ? fallbackName.split(" ")[0] || "" : "";
        const fallbackLastName = fallbackName ? fallbackName.split(" ").slice(1).join(" ") || "" : "";
        // A webhook refresh only upgrades: keep the stored type/premium flag unless
        // Unipile reports a paid seat.
        const classified = classifyLinkedInAccount(accountDetails);
        const isPremium = classified.isPremium || (account.is_premium === 1);
        const accountType = classified.accountType !== "classic"
            ? classified.accountType
            : (account.linkedin_account_type || "classic");
        const publicIdentifier = linkedinUserId?.publicIdentifier;
        const profileUrl = publicIdentifier ? `https://www.linkedin.com/in/${publicIdentifier}` : (account.profile_url || null);
        const profilePictureUrl = userProfileData?.profile_picture_url_large ||
            userProfileData?.profile_picture_url ||
            account.profile_picture_url ||
            null;
        const connectionsCount = typeof userProfileData?.connections_count === "number"
            ? userProfileData.connections_count
            : account.connections_count || 0;
        const location = userProfileData?.location || account.location || null;
        const headline = userProfileData?.headline || account.headline || null;
        let occupation = account.occupation || null;
        let currentCompany = account.current_company || null;
        if (userProfileData?.work_experience && Array.isArray(userProfileData.work_experience)) {
            const workExp = userProfileData.work_experience;
            const currentJobs = workExp.filter((job) => job.current === true);
            if (currentJobs.length > 0) {
                occupation = currentJobs[0].position || currentJobs[0].company || null;
                currentCompany = currentJobs[0].company || null;
            }
            else if (workExp.length > 0) {
                occupation = workExp[0].position || workExp[0].company || null;
                currentCompany = workExp[0].company || null;
            }
        }
        const contactInfo = userProfileData?.contact_info;
        const emails = contactInfo?.emails;
        const email = emails?.[0] || account.email || null;
        const firstName = userProfileData?.first_name || fallbackFirstName || account.first_name || "";
        const lastName = userProfileData?.last_name || fallbackLastName || account.last_name || "";
        const accountName = accountDetails.name || account.account_name || "Unnamed Account";
        // The refresh never writes the Unipile id, and only touches the row while it still holds the id it was read with. Until 2026-12-03 it
        // wrote account.account_id back: a status notice handled at the same moment as a reconnect wrote the OLD id over the new one, the old
        // Unipile account was then deleted as superseded, and its DELETED notice removed the live account (the founder's, with 8 campaigns).
        const refreshed = await execute(`UPDATE linkedin_accounts SET
         provider_id = COALESCE(?, provider_id),
         account_name = ?,
         first_name = ?,
         last_name = ?,
         profile_url = ?,
         profile_picture_url = ?,
         connections_count = ?,
         location = ?,
         headline = ?,
         occupation = ?,
         current_company = ?,
         email = ?,
         is_premium = ?,
         linkedin_account_type = ?,
         status = ?,
         last_activity = ?,
         updated_at = ?
       WHERE id = ? AND account_id = ?`, [
            providerId || account.provider_id,
            accountName,
            firstName,
            lastName,
            profileUrl,
            profilePictureUrl,
            connectionsCount,
            location,
            headline,
            occupation,
            currentCompany,
            email,
            isPremium ? 1 : 0,
            accountType,
            newStatus,
            new Date(),
            new Date(),
            account.id,
            account.account_id,
        ]);
        if (Number((refreshed as any)?.affectedRows ?? 1) === 0) {
            log.info({ id: account.id, accountId: account.account_id }, "[UNIPILE_WEBHOOK] the account switched to another Unipile id meanwhile; this refresh is dropped");
            return;
        }
        log.info({ id: account.id, accountId: account.account_id, newStatus }, "[UNIPILE_WEBHOOK] Account refreshed and status updated");
        await appendWebhookLog({
            event: "account_refreshed",
            id: account.id,
            accountId: account.account_id,
            newStatus,
            hadProfileData: !!userProfileData,
        });
    }
    catch (e) {
        const errMsg = e instanceof Error ? e.message : String(e);
        log.error({ err: e, id: account.id }, `[UNIPILE_WEBHOOK] refreshAccountDetails failed: ${errMsg}`);
        await execute("UPDATE linkedin_accounts SET status = ?, updated_at = ? WHERE id = ?", [newStatus, new Date(), account.id]);
        log.info({ id: account.id, newStatus }, "[UNIPILE_WEBHOOK] Status updated despite refresh failure");
    }
}
async function createLinkedInAccountFromUnipile(_db, unipileAccountId, userId, workspaceId, log) {
    log.info({ unipileAccountId, userId, workspaceId }, "[UNIPILE_WEBHOOK] createLinkedInAccountFromUnipile: starting");
    await appendWebhookLog({
        event: "createLinkedInAccountFromUnipile.start",
        unipileAccountId,
        userId,
        workspaceId,
    });
    log.info(`[WEBHOOK] Fetching account details for: ${unipileAccountId}`);
    const accountDetails = await unipileFetch(`/api/v1/accounts/${unipileAccountId}`);
    log.info({ accountDetails }, "[WEBHOOK] Account details");
    await appendWebhookLog({ event: "account_details.fetched", unipileAccountId, accountDetails });
    const linkedinUserId = accountDetails.connection_params?.im;
    const imUsername = linkedinUserId?.username;
    const classified = classifyLinkedInAccount(accountDetails);
    const accountType = classified.accountType;
    let isPremium = classified.isPremium;
    log.info(`[WEBHOOK] Account type: ${accountType}, premium: ${isPremium}`);
    if (!linkedinUserId) {
        const errMsg = "LinkedIn provider_id not found in account details";
        log.error({ unipileAccountId, accountDetails }, `[UNIPILE_WEBHOOK] ❌ ${errMsg}`);
        await appendWebhookLog({ event: "error", errMsg, unipileAccountId, accountDetails });
        throw new Error(errMsg);
    }
    const providerId = linkedinUserId.id;
    let userProfileData = null;
    if (providerId) {
        try {
            userProfileData = await unipileFetch(`/api/v1/users/${providerId}?account_id=${unipileAccountId}&linkedin_sections=experience`);
            log.info("[WEBHOOK] User profile data retrieved.");
            await appendWebhookLog({ event: "user_profile.fetched", providerId, unipileAccountId });
            // The profile endpoint often omits these flags for Sales Nav / Recruiter seats,
            // so it can add to the account-level answer but never clear it.
            isPremium =
                isPremium ||
                    userProfileData?.is_premium === true ||
                    (userProfileData?.premiumId != null);
            log.info(`[WEBHOOK] Premium status: ${isPremium}`);
        }
        catch (e) {
            const errMsg = e instanceof Error ? e.message : String(e);
            log.warn({ err: e }, "[WEBHOOK] Failed to fetch user profile — continuing with limited data");
            await appendWebhookLog({ event: "user_profile.failed", providerId, unipileAccountId, errMsg });
        }
    }
    const fallbackName = imUsername || accountDetails.name || null;
    const fallbackFirstName = fallbackName ? fallbackName.split(" ")[0] || "" : "";
    const fallbackLastName = fallbackName ? fallbackName.split(" ").slice(1).join(" ") || "" : "";
    // Extract work experience — mirrors v1
    let occupation = null;
    let currentCompany = null;
    if (userProfileData?.work_experience && Array.isArray(userProfileData.work_experience)) {
        const workExp = userProfileData.work_experience;
        const currentJobs = workExp.filter((job) => job.current === true);
        if (currentJobs.length > 0) {
            occupation = currentJobs[0].position || currentJobs[0].company || null;
            currentCompany = currentJobs[0].company || null;
        }
        else if (workExp.length > 0) {
            // A profile with no listed jobs is normal (new, student, sparse): leave occupation empty, still connect.
            occupation = workExp[0].position || workExp[0].company || null;
            currentCompany = workExp[0].company || null;
        }
    }
    // Profile picture — mirrors v1
    const profilePictureUrl = userProfileData?.profile_picture_url_large || userProfileData?.profile_picture_url || null;
    // Connections count
    const connectionsCount = typeof userProfileData?.connections_count === "number" ? userProfileData.connections_count : 0;
    // Profile URL — mirrors v1
    const publicIdentifier = linkedinUserId?.publicIdentifier;
    const profileUrl = publicIdentifier ? `https://www.linkedin.com/in/${publicIdentifier}` : null;
    // Email — mirrors v1
    const contactInfo = userProfileData?.contact_info;
    const emails = contactInfo?.emails;
    const email = emails?.[0] || null;
    // Check if account already exists by account_id OR provider_id
    // (provider_id check is critical: if Unipile re-creates an account with a new
    // account_id but same provider_id, we must update, not insert a duplicate)
    // Which row is this identity? One LinkedIn person has ONE row per workspace and that row keeps its id for good, whatever Unipile id the
    // person has now: so a real row of the same provider_id comes first (a fresh connect after Unipile lost the account gets a NEW Unipile id),
    // then a real row with this Unipile id, and only then our unfinished placeholder (made by the status notice before this step). The old
    // single `... OR ... LIMIT 1` could pick the placeholder over the real row and leave the real row (the one everything points at) behind.
    // connect: sees removed rows too (a removed row of this person in THIS workspace is revived, never duplicated)
    const candidates: any[] = await query("SELECT * FROM linkedin_accounts WHERE account_id = ? OR provider_id = ?", [unipileAccountId, providerId]);
    const isReal = (r: any) => r.workspace_id && r.workspace_id !== PENDING_WORKSPACE_ID;
    const isLive = (r: any) => !r.removed_at;
    // Connecting NEVER moves a row between workspaces (its leads, campaigns and lists stay where they are; the explicit Move in Accounts is the
    // only mover). So rows are matched ONLY inside the workspace being connected from:
    // 1. a live row of this person here; 2. a live row here with this Unipile id; 3. this person's REMOVED row here: revived with the same id;
    // 4. our placeholder. A removed row in ANOTHER workspace is ignored (it neither blocks this connect nor is moved here). A LIVE row of this
    // person in another workspace is not matched either: when there is none of this person live here, the connect is refused (see below).
    const here = (r: any) => r.workspace_id === workspaceId;
    const existingAccount =
        candidates.filter((r) => isReal(r) && isLive(r) && here(r) && r.provider_id === providerId)[0] ??
        candidates.filter((r) => isReal(r) && isLive(r) && here(r) && r.account_id === unipileAccountId)[0] ??
        candidates.find((r) => isReal(r) && !isLive(r) && r.workspace_id === workspaceId && r.provider_id === providerId && r.removed_reason !== "merged") ??
        candidates.find((r) => !isReal(r) && r.account_id === unipileAccountId) ??
        null;
    const reviving = !!existingAccount && !isLive(existingAccount);
    // the same person (or this very Unipile account) is a LIVE row of another workspace, and nothing live of theirs is here
    const liveElsewhere = candidates.find((r) => isReal(r) && isLive(r) && !here(r) && (r.provider_id === providerId || r.account_id === unipileAccountId)) ?? null;
    const liveHere = !!existingAccount && isLive(existingAccount) && isReal(existingAccount);
    // placeholders of the same Unipile id that lose to a real row are ours and unfinished: they are removed once the real row is updated
    const strayPlaceholders = candidates.filter((r) => !isReal(r) && r.account_id === unipileAccountId && r.id !== existingAccount?.id);
    if (existingAccount) {
        await appendWebhookLog({
            event: "found_existing_by_account_id_or_provider_id",
            existingId: existingAccount.id,
            existingAccountId: existingAccount.account_id,
            existingProviderId: existingAccount.provider_id,
            unipileAccountId,
            providerId,
        });
    }
    const accountName = accountDetails.name || "Unnamed Account";
    const firstName = userProfileData?.first_name || fallbackFirstName;
    const lastName = userProfileData?.last_name || fallbackLastName;
    const location = userProfileData?.location || null;
    const headline = userProfileData?.headline || null;
    await appendWebhookLog({
        event: "db_write.about_to_write",
        unipileAccountId,
        userId,
        workspaceId,
        providerId,
        accountName,
        firstName,
        lastName,
        isPremium,
        accountType,
        existing: !!existingAccount,
        existingId: existingAccount?.id ?? null,
    });
    // This path is reachable without a session (the hosted-link notification and the browser callback post
    // `user_id` / `workspace_id` themselves), so check them before writing: the user must be able to open the
    // workspace, and an account that already exists may only be re-attached by someone who can open ITS workspace.
    // Without this a forged call moved any customer's LinkedIn account into the caller's workspace.
    if (!(await userCanAccessWorkspace(userId, workspaceId))) {
        log.warn({ unipileAccountId, userId, workspaceId }, "[UNIPILE_WEBHOOK] Refusing: user cannot access the target workspace");
        throw new Error("That user cannot use the requested workspace");
    }
    // Free-trial gate: one LinkedIn person belongs to the first Plutomis user who connected them. Another user's attempt is refused here:
    // nothing is created or revived, and the Unipile account just made for THIS attempt (unipileAccountId, from this callback) is deleted.
    // A reconnect of an account that already is a live row of this workspace under the same Unipile id (by the person who connected it, or
    // the workspace owner, the rule of the reconnect link) creates nothing new and is not gated.
    {
        let isReconnect = false;
        const sameIdRow = candidates.find((r: any) => isReal(r) && isLive(r) && r.account_id === unipileAccountId && r.provider_id === providerId && r.workspace_id === workspaceId);
        if (sameIdRow) {
            if (sameIdRow.user_id === userId) isReconnect = true;
            else {
                const ws: any = await queryOne("SELECT owner_user_id FROM workspaces WHERE id = ? LIMIT 1", [workspaceId]);
                isReconnect = !!ws && ws.owner_user_id === userId;
            }
        }
        if (!isReconnect) await gateLinkedInConnect({ providerId, userId, workspaceId, unipileAccountId, source: "hosted", log });
    }
    // The placeholder row the CONNECTING / OK notice creates (see handleAccountStatusUpdate) has workspace_id "pending-workspace",
    // which belongs to nobody and which no user can open: it is OUR unfinished row, not another customer's account, so claiming it
    // is the whole point of this step. Any real workspace on the row is still checked.
    const existingIsPlaceholder = existingAccount?.workspace_id === PENDING_WORKSPACE_ID;
    // The same LinkedIn person is live in ANOTHER workspace and not here: refuse. Nothing is created, moved or changed; our placeholder goes;
    // only the NEW Unipile account of this attempt is deleted (never an id the existing row or an alias uses, so its account stays live).
    // After the gate above: a different user is refused there first, with its own message.
    if (liveElsewhere && !liveHere) {
        log.warn({ unipileAccountId, userId, workspaceId, otherWorkspaceId: liveElsewhere.workspace_id }, "[UNIPILE_WEBHOOK] Refusing: the LinkedIn account is already live in another workspace (connect never moves an account)");
        await appendWebhookLog({ event: "refused_other_workspace", unipileAccountId, userId, workspaceId, existingId: liveElsewhere.id });
        await refuseConnectInOtherWorkspace({ providerId, userId, workspaceId, unipileAccountId, source: "hosted", log });
    }
    if (existingAccount && existingAccount.workspace_id && !existingIsPlaceholder && !(await userCanAccessWorkspace(userId, existingAccount.workspace_id))) {
        log.warn({ unipileAccountId, userId, existingWorkspace: existingAccount.workspace_id }, "[UNIPILE_WEBHOOK] Refusing: account belongs to another workspace");
        throw new Error("This LinkedIn account already belongs to another workspace");
    }
    if (existingAccount) {
        // Update existing account — use id (not account_id) since we may have found by provider_id
        // a revived row comes back live (removed_at cleared) with the same id; campaigns stay paused until a person presses Start
        await execute(`UPDATE linkedin_accounts SET
         ${REVIVE_SET_SQL},
         provider_id = CASE WHEN provider_id IN ('', 'pending-provider') THEN ? ELSE provider_id END,
         account_id = ?,
         user_id = ?,
         ${existingIsPlaceholder ? "workspace_id = ?," : ""}
         account_name = ?, first_name = ?, last_name = ?, profile_url = ?,
         profile_picture_url = ?, connections_count = ?, location = ?,
         headline = ?, occupation = ?, current_company = ?, email = ?,
         is_premium = ?, linkedin_account_type = ?, status = ?,
         last_activity = ?, updated_at = ?
       WHERE id = ?`, [
            providerId,
            unipileAccountId,
            userId,
            // a row of a workspace never changes workspace here: only our own unfinished placeholder is given one
            ...(existingIsPlaceholder ? [workspaceId] : []),
            accountName, firstName, lastName, profileUrl,
            profilePictureUrl, connectionsCount, location,
            headline, occupation, currentCompany, email,
            isPremium ? 1 : 0, accountType, "active",
            new Date(), new Date(),
            existingAccount.id,
        ]);
        if (reviving) log.info({ id: existingAccount.id, workspaceId }, "[WEBHOOK] a removed LinkedIn account was connected again: the same row is live again");
        // The row keeps its id; only its Unipile id changes. Keep the old Unipile id so anything still carrying it resolves to this row.
        if (!existingIsPlaceholder) await recordAccountAlias(existingAccount, existingAccount.account_id, unipileAccountId, log);
        // A revived row has no Unipile id of its own any more: removal emptied `account_id` (retireLinkedInAccounts) after recording that id as an alias, so the
        // call above has nothing to record (that is why a revive wrote no alias line). The id this connect replaces is the NEWEST alias of the row: it is marked
        // replaced now, which is what makes the hourly chat-id repair (accountsReconnectedRecently) pick the account up.
        if (reviving && !existingIsPlaceholder) await markAliasesReplacedNow(existingAccount.id, log);
        for (const p of strayPlaceholders) await execute("DELETE FROM linkedin_accounts WHERE id = ? AND workspace_id = ?", [p.id, PENDING_WORKSPACE_ID]);
        // the same person's earlier Unipile accounts of this row may still live at Unipile: one profile, one Unipile account
        if (!existingIsPlaceholder) await deleteSupersededUnipileAccounts(existingAccount.id, unipileAccountId, [existingAccount.account_id], log);
        await carryTodayCounters(existingAccount.id, providerId, log);
        log.info(`[WEBHOOK] LinkedIn account updated with ID: ${existingAccount.id}`);
        await appendWebhookLog({ event: "db_write.updated", id: existingAccount.id, unipileAccountId });
        if (!existingIsPlaceholder) {
            // The stored chat ids of the account died with its old Unipile account: repair them now, in the background (never blocks or fails the connect).
            // Unipile may still be syncing the new account; repairChatIdsAfterReconnect tries once more after a few minutes and the hourly cron keeps going.
            // (not for the second delivery of the same connect: the row already holds this Unipile id and was not revived)
            if (reviving || existingAccount.account_id !== unipileAccountId) {
                try {
                    void Promise.resolve(repairChatIdsAfterReconnect({ id: existingAccount.id, account_id: unipileAccountId, workspace_id: existingAccount.workspace_id, provider_id: existingAccount.provider_id && existingAccount.provider_id !== "pending-provider" ? existingAccount.provider_id : providerId }, log)).catch(() => undefined);
                }
                catch { /* never fails the connect */ }
            }
        }
    }
    else {
        // Insert new account — mirrors v1 exactly, plus v1 weekly-limit defaults
        // so the source-of-truth weekly fields are populated immediately and the
        // accountDailyLimit()/accountInmailDailyLimit() helpers resolve correctly
        // before any Unipile refresh runs.
        const newId = crypto.randomUUID();
        const weeklyConnectionLimit = 100; // v1 default → daily = floor(100/7) = 14
        const weeklyInmailLimit = 70;      // v1 default → daily = floor(70/7)  = 10
        await execute(`INSERT INTO linkedin_accounts (
         id, account_id, provider_id, user_id, workspace_id,
         account_name, first_name, last_name, profile_url,
         profile_picture_url, connections_count, location,
         headline, occupation, current_company, email,
         is_premium, linkedin_account_type, status,
         weekly_connection_limit, weekly_inmail_limit,
         last_activity, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            newId,
            unipileAccountId,
            providerId,
            userId,
            workspaceId,
            accountName,
            firstName,
            lastName,
            profileUrl,
            profilePictureUrl,
            connectionsCount,
            location,
            headline,
            occupation,
            currentCompany,
            email,
            isPremium ? 1 : 0,
            accountType,
            "active",
            weeklyConnectionLimit,
            weeklyInmailLimit,
            new Date(),
            new Date(),
            new Date(),
        ]);
        await carryTodayCounters(newId, providerId, log);
        log.info(`[WEBHOOK] SUCCESS: LinkedIn account created for workspace_id: ${workspaceId}, provider_id: ${providerId}, weekly_connection_limit=${weeklyConnectionLimit}, weekly_inmail_limit=${weeklyInmailLimit}`);
        await appendWebhookLog({ event: "db_write.inserted", id: newId, unipileAccountId, workspaceId, userId, providerId, weeklyConnectionLimit, weeklyInmailLimit });
    }
}
