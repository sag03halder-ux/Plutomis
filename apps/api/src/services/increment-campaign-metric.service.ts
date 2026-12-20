import { query, queryOne, execute } from "@plutomis/db";
import crypto from "crypto";
import { liveCampaignTouched } from "./live/events.js";

/**
 * v1-faithful incrementCampaignMetric.
 *
 * Mirrors /root/v1/appwrite-functions/incrementCampaignMetric/index.js line-for-line:
 *
 *   1. Validate metric_name against the v1 whitelist.
 *   2. Resolve campaign → workspace_id + cumulative values.
 *   3. UPDATE-or-INSERT campaign_metrics.daily_metrics (JSON array of {date, metric})
 *      with 90-day rolling window.
 *   4. UPDATE campaigns.X_count (lifetime cumulative).
 *   5. UPDATE linkedin_accounts.daily_metrics (per-account JSON counter).
 *
 * Same three writes as v1 — just running on MariaDB instead of Appwrite Functions.
 * The two persistence layers (Appwrite doc locks vs MariaDB row locks) both
 * guarantee serialized per-key writes.
 */

import { CAMPAIGN_METRICS_RETENTION_DAYS } from "../lib/metrics-retention.js";
// Rolling window of per-day entries kept in campaign_metrics.daily_metrics (see lib/metrics-retention.ts).
const MAX_DAYS = CAMPAIGN_METRICS_RETENTION_DAYS;

// Exact v1 metric whitelist
const VALID_METRICS = [
    "profile_views",
    "invites_sent",
    "accepted",
    "messages_sent",
    "inmails",
    "replies",
    // v2 extensions (beyond v1's original 6) — kept so all services can use
    // the same helper without needing a separate path.
    "skills_endorsed",
    "feed_comments",
    "connections_withdrawn",
    "leads_initialized",
    // a post-acceptance re-view of a profile (cron:view-connected-profiles): its own account counter, so re-views never use up the
    // first profile views a connection request needs. It has no campaign column: pass it without a campaign_id.
    "profile_reviews",
];

// v1 metric → campaigns.X_count column map
const METRIC_TO_CAMPAIGN_FIELD = {
    profile_views: "profile_views_count",
    invites_sent: "sent_count",
    accepted: "accepted_count",
    messages_sent: "messages_sent_count",
    replies: "replies_received_count",
    inmails: "inmails_sent_count",
    // v2 extensions
    skills_endorsed: null,        // account-only — no campaign row column
    feed_comments: null,
    connections_withdrawn: null,
    leads_initialized: null,
};

interface IncrementInput {
    campaign_id?: string;
    metric_name: string;
    date?: string;            // YYYY-MM-DD UTC; defaults to today
    increment_by?: number;    // default 1
    account_id?: string;      // optional — for the per-account write
    /** the account's counter was already taken atomically by the caller (lib/linkedin-budget.ts): write the campaign's rows only */
    skip_account?: boolean;
}

interface IncrementResult {
    success: boolean;
    metric_name: string;
    previous_value: number;
    new_value: number;
    date: string;
    created: boolean;             // true if a new CampaignMetrics row was inserted
    total_days: number;
    campaign_total_updated: boolean;
}

export async function incrementCampaignMetric(
    _db: any,
    input: IncrementInput,
    log?: any,
): Promise<IncrementResult> {
    const incrementBy = input.increment_by ?? 1;
    const targetDate =
        input.date || new Date().toISOString().split("T")[0];

    if (!input.metric_name) {
        throw new Error("incrementCampaignMetric: metric_name required");
    }
    if (!VALID_METRICS.includes(input.metric_name)) {
        throw new Error(
            `incrementCampaignMetric: invalid metric_name. Must be one of: ${VALID_METRICS.join(", ")}`,
        );
    }

    log?.info?.(
        `[INCREMENT_METRIC] Campaign ${input.campaign_id ?? "(none)"} - ${input.metric_name} +${incrementBy} on ${targetDate}`,
    );

    // ---------- write 3: linkedin_accounts.daily_metrics (if account_id supplied) ----------
    // v1 wrote the account counter UNCONDITIONALLY when account_id resolved from the campaign.
    // We mirror that: if account_id is provided OR the campaign has exactly one account bound,
    // we tick the per-account JSON counter. The resolution matches v1 lines 219-233.
    let accountId: string | null | undefined = input.account_id;

    // ---------- write 2 + main writes need a campaign ----------
    let campaign: any = null;
    let previousValue = 0;
    let newValue = incrementBy;
    let metricsDocId: string | null = null;
    let dailyMetrics: any[] = [];
    let created = false;
    let campaignTotalUpdated = false;

    if (input.campaign_id) {
        campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? LIMIT 1", [input.campaign_id]);
        if (!campaign) {
            throw new Error(`incrementCampaignMetric: campaign ${input.campaign_id} not found`);
        }
        // Resolve account_id from the campaign if not passed (matches v1 lines 226-233)
        if (!accountId) {
            // linkedin_account_ids comes back from MariaDB as a JSON string, so this branch has
            // never resolved an account for campaigns that use it. That is relied on:
            // send-chat-message and send-inmail pass `account_id: undefined` because
            // claimChatSlot / claimInmailSlot already ticked the account atomically, and
            // parsing the column here would count every message twice. Left as it was.
            if (campaign.linkedin_account_ids && campaign.linkedin_account_ids.length > 0) {
                if (campaign.linkedin_account_ids.length === 1) {
                    accountId = campaign.linkedin_account_ids[0];
                }
            } else if (campaign.linkedin_account_id) {
                accountId = campaign.linkedin_account_id;
            }
        }

        // Load existing campaign_metrics row
        const existing = await queryOne(
            "SELECT id, daily_metrics FROM campaign_metrics WHERE campaign_id = ? LIMIT 1",
            [input.campaign_id],
        );

        if (existing) {
            metricsDocId = existing.id;
            try {
                const raw = (existing.daily_metrics || "").toString().trim() || "[]";
                dailyMetrics = JSON.parse(raw);
                if (!Array.isArray(dailyMetrics)) dailyMetrics = [];
            } catch (e) {
                log?.warn?.(
                    `[INCREMENT_METRIC] Warning: Failed to parse daily_metrics, starting fresh`,
                );
                dailyMetrics = [];
            }
        }

        // Find or create entry for target date
        let dayEntry = dailyMetrics.find((d: any) => d?.date === targetDate);
        if (dayEntry) {
            previousValue = Number(dayEntry[input.metric_name] || 0);
            newValue = previousValue + incrementBy;
            dayEntry[input.metric_name] = newValue;
        } else {
            // New day entry — match v1's "fresh object with all 6 keys" pattern
            dayEntry = {
                date: targetDate,
                profile_views: 0,
                invites_sent: 0,
                accepted: 0,
                messages_sent: 0,
                inmails: 0,
                replies: 0,
            };
            dayEntry[input.metric_name] = incrementBy;
            dailyMetrics.push(dayEntry);
            created = true;
        }

        // Sort newest-first, trim to MAX_DAYS (v1 line 160-164)
        dailyMetrics.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));
        if (dailyMetrics.length > MAX_DAYS) {
            dailyMetrics = dailyMetrics.slice(0, MAX_DAYS);
            log?.info?.(`[INCREMENT_METRIC] Trimmed to ${MAX_DAYS} days`);
        }

        const dailyMetricsJson = JSON.stringify(dailyMetrics);
        // MariaDB datetime columns need "YYYY-MM-DD HH:MM:SS" — toISOString() includes 'T' and 'Z'
        const nowSql = new Date()
            .toISOString()
            .replace("T", " ")
            .replace(/\.\d+Z$/, "");

        if (metricsDocId) {
            // Upsert (v1 lines 169-189)
            await execute(
                `UPDATE campaign_metrics SET daily_metrics = ?, last_updated = ? WHERE id = ?`,
                [dailyMetricsJson, nowSql, metricsDocId],
            );
            log?.info?.(
                `[INCREMENT_METRIC] Updated daily ${input.metric_name}: ${previousValue} → ${newValue}`,
            );
        } else {
            const newId = crypto.randomUUID();
            await execute(
                `INSERT INTO campaign_metrics (id, campaign_id, workspace_id, daily_metrics, last_updated, created_at)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [newId, input.campaign_id, campaign.workspace_id, dailyMetricsJson, nowSql, nowSql],
            );
            log?.info?.(
                `[INCREMENT_METRIC] Created new CampaignMetrics document with ${input.metric_name}: ${incrementBy}`,
            );
        }

        // ---------- write 2: campaigns.X_count (lifetime cumulative) ----------
        // v1 lines 192-215. Only valid metrics get a campaign row column.
        const campaignField = METRIC_TO_CAMPAIGN_FIELD[input.metric_name];
        if (campaignField) {
            try {
                const currentCampaignValue = Number(campaign[campaignField] || 0);
                const newCampaignValue = currentCampaignValue + incrementBy;
                await execute(
                    `UPDATE campaigns SET ${campaignField} = ? WHERE id = ?`,
                    [newCampaignValue, input.campaign_id],
                );
                campaignTotalUpdated = true;
                log?.info?.(
                    `[INCREMENT_METRIC] Updated campaign ${campaignField}: ${currentCampaignValue} → ${newCampaignValue}`,
                );
            } catch (e) {
                log?.warn?.(
                    `[INCREMENT_METRIC] Warning: Failed to update campaign cumulative: ${e?.message}`,
                );
            }
        }
        liveCampaignTouched(input.campaign_id, input.metric_name); // Live Activity, opt in (no-op unless LIVE_ACTIVITIES_ENABLED)
    } // if (campaign_id)

    if (input.skip_account) accountId = undefined; // taken already by the caller's reservation

    // ---------- write 3: linkedin_accounts.daily_metrics (per-account JSON counter) ----------
    // v1 lines 217-330. Only fires if accountId resolves.
    if (accountId) {
        try {
            const accountDoc = await queryOne(
                "SELECT daily_metrics FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1",
                [accountId],
            );
            if (accountDoc) {
                let accountDailyMetrics: Record<string, any> = {};
                try {
                    const raw = (accountDoc.daily_metrics || "").toString().trim();
                    accountDailyMetrics = raw ? JSON.parse(raw) : {};
                } catch (e) {
                    accountDailyMetrics = {};
                }

                const todayMetric = { ...(accountDailyMetrics[targetDate] || {}) };
                // v1's full mapping (lines 269-293)
                if (input.metric_name === "profile_views") {
                    todayMetric.profiles_viewed =
                        (Number(todayMetric.profiles_viewed) || 0) + incrementBy;
                } else if (input.metric_name === "profile_reviews") {
                    todayMetric.profiles_reviewed =
                        (Number(todayMetric.profiles_reviewed) || 0) + incrementBy;
                } else if (
                    input.metric_name === "invites_sent" ||
                    input.metric_name === "connections_sent"
                ) {
                    todayMetric.connections_sent =
                        (Number(todayMetric.connections_sent) || 0) + incrementBy;
                } else if (input.metric_name === "messages_sent") {
                    todayMetric.messages_sent =
                        (Number(todayMetric.messages_sent) || 0) + incrementBy;
                } else if (input.metric_name === "replies") {
                    todayMetric.replies_received =
                        (Number(todayMetric.replies_received) || 0) + incrementBy;
                } else if (input.metric_name === "inmails") {
                    todayMetric.inmails_sent =
                        (Number(todayMetric.inmails_sent) || 0) + incrementBy;
                } else if (input.metric_name === "skills_endorsed") {
                    todayMetric.skills_endorsed =
                        (Number(todayMetric.skills_endorsed) || 0) + incrementBy;
                } else if (input.metric_name === "feed_comments") {
                    todayMetric.feed_comments =
                        (Number(todayMetric.feed_comments) || 0) + incrementBy;
                } else if (input.metric_name === "connections_withdrawn") {
                    todayMetric.connections_withdrawn =
                        (Number(todayMetric.connections_withdrawn) || 0) + incrementBy;
                } else if (input.metric_name === "leads_initialized") {
                    todayMetric.leads_initialized =
                        (Number(todayMetric.leads_initialized) || 0) + incrementBy;
                }

                accountDailyMetrics[targetDate] = todayMetric;

                // Prune to 90 days (v1 lines 299-308)
                const sortedDates = Object.keys(accountDailyMetrics).sort().reverse();
                if (sortedDates.length > 90) {
                    const datesKeep = sortedDates.slice(0, 90);
                    const newMetrics: Record<string, any> = {};
                    datesKeep.forEach((d) => (newMetrics[d] = accountDailyMetrics[d]));
                    accountDailyMetrics = newMetrics;
                }

                await execute(
                    `UPDATE linkedin_accounts SET daily_metrics = ?, last_activity = ? WHERE id = ?`,
                    [JSON.stringify(accountDailyMetrics), new Date(), accountId],
                );
                log?.info?.(
                    `[INCREMENT_METRIC] Updated account ${accountId} daily metrics for ${input.metric_name}`,
                );
            }
        } catch (e) {
            log?.warn?.(
                `[INCREMENT_METRIC] Warning: Failed to update account metrics: ${e?.message}`,
            );
        }
    }

    return {
        success: true,
        metric_name: input.metric_name,
        previous_value: previousValue,
        new_value: newValue,
        date: targetDate,
        created,
        total_days: dailyMetrics.length,
        campaign_total_updated: campaignTotalUpdated,
    };
}

export { VALID_METRICS };
