export const ACTION_SEND_INMAIL = "action:send-inmail";
export async function runSendInMailJob(_db, data, log) {
    log?.info({ lead_id: data.lead_id, campaign_id: data.campaign_id }, "[SEND_INMAIL] Processing InMail job");
    // Dynamically import to avoid circular issues
    const { sendInMail } = await import("../services/send-inmail.service.js");
    const input = {
        profile_id: data.profile_id,
        account_id: data.account_id,
        message: data.message,
        subject: data.subject,
        lead_id: data.lead_id,
        campaign_id: data.campaign_id,
    };
    const result = await sendInMail(_db, input, log);
    return result;
}
