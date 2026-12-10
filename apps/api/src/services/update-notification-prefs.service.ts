import { queryOne, execute } from "@plutomis/db";
export async function updateNotificationPrefs(_db, input, log) {
    const existing = await queryOne("SELECT * FROM user_notification_prefs WHERE user_id = ?", [input.user_id]);
    if (existing) {
        const sets = ["updated_at = ?"];
        const vals = [new Date()];
        if (input.email_enabled !== undefined) {
            sets.push("email_enabled = ?");
            vals.push(input.email_enabled);
        }
        if (input.push_enabled !== undefined) {
            sets.push("push_enabled = ?");
            vals.push(input.push_enabled);
        }
        if (input.in_app_enabled !== undefined) {
            sets.push("in_app_enabled = ?");
            vals.push(input.in_app_enabled);
        }
        if (input.digest_mode !== undefined) {
            sets.push("digest_mode = ?");
            vals.push(input.digest_mode);
        }
        if (input.digest_frequency !== undefined) {
            sets.push("digest_frequency = ?");
            vals.push(input.digest_frequency);
        }
        if (input.quiet_hours_start !== undefined) {
            sets.push("quiet_hours_start = ?");
            vals.push(input.quiet_hours_start);
        }
        if (input.quiet_hours_end !== undefined) {
            sets.push("quiet_hours_end = ?");
            vals.push(input.quiet_hours_end);
        }
        if (input.timezone !== undefined) {
            sets.push("timezone = ?");
            vals.push(input.timezone);
        }
        if (input.notify_lead_accepted !== undefined) {
            sets.push("notify_lead_accepted = ?");
            vals.push(input.notify_lead_accepted);
        }
        if (input.notify_lead_replied !== undefined) {
            sets.push("notify_lead_replied = ?");
            vals.push(input.notify_lead_replied);
        }
        if (input.notify_lead_engaged !== undefined) {
            sets.push("notify_lead_engaged = ?");
            vals.push(input.notify_lead_engaged);
        }
        if (input.notify_campaign_complete !== undefined) {
            sets.push("notify_campaign_complete = ?");
            vals.push(input.notify_campaign_complete);
        }
        if (input.notify_campaign_daily !== undefined) {
            sets.push("notify_campaign_daily = ?");
            vals.push(input.notify_campaign_daily);
        }
        if (input.notify_system_alerts !== undefined) {
            sets.push("notify_system_alerts = ?");
            vals.push(input.notify_system_alerts);
        }
        if (input.notify_weekly_report !== undefined) {
            sets.push("notify_weekly_report = ?");
            vals.push(input.notify_weekly_report);
        }
        if (input.fcm_token !== undefined) {
            sets.push("fcm_token = ?");
            vals.push(input.fcm_token);
        }
        if (input.apns_token !== undefined) {
            sets.push("apns_token = ?");
            vals.push(input.apns_token);
        }
        vals.push(input.user_id);
        await execute(`UPDATE user_notification_prefs SET ${sets.join(", ")} WHERE user_id = ?`, vals);
    }
    else {
        await execute(`INSERT INTO user_notification_prefs (user_id, email_enabled, push_enabled, in_app_enabled,
       digest_mode, digest_frequency, quiet_hours_start, quiet_hours_end, timezone,
       notify_lead_accepted, notify_lead_replied, notify_lead_engaged, notify_campaign_complete,
       notify_campaign_daily, notify_system_alerts, notify_weekly_report, fcm_token, apns_token, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            input.user_id,
            input.email_enabled ?? true,
            input.push_enabled ?? true,
            input.in_app_enabled ?? true,
            input.digest_mode ?? "immediate",
            input.digest_frequency ?? "daily",
            input.quiet_hours_start ?? null,
            input.quiet_hours_end ?? null,
            input.timezone ?? "UTC",
            input.notify_lead_accepted ?? true,
            input.notify_lead_replied ?? true,
            input.notify_lead_engaged ?? true,
            input.notify_campaign_complete ?? true,
            input.notify_campaign_daily ?? false,
            input.notify_system_alerts ?? true,
            input.notify_weekly_report ?? false,
            input.fcm_token ?? null,
            input.apns_token ?? null,
            new Date(),
        ]);
    }
    const prefs = await queryOne("SELECT * FROM user_notification_prefs WHERE user_id = ?", [input.user_id]);
    log.info({ user_id: input.user_id }, "Notification prefs updated");
    return { success: true, prefs };
}
