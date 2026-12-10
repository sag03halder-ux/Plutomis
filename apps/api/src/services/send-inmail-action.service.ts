import { sendInMail } from "./send-inmail.service.js";
export async function runSendInmailAction(db, data, log) {
    if (!data.profile_id || !data.account_id || !data.message || !data.lead_id) {
        throw new Error("action:send-inmail requires profile_id, account_id, message, lead_id");
    }
    return sendInMail(db, {
        profile_id: data.profile_id,
        account_id: data.account_id,
        message: data.message,
        subject: data.subject,
        lead_id: data.lead_id,
        campaign_id: data.campaign_id,
    }, log);
}
