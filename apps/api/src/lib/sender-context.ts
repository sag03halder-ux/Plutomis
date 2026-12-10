/**
 * The values the message personaliser (lib/personalize-message.ts) reads, built from a raw database row.
 *
 * Why this exists: the follow-up send read the sender's name from `linkedin_accounts.name`, a column that does not exist (it is `account_name`),
 * and the follow-up cron and the connection-note cron handed the personaliser a raw `leads` row (snake_case) or only three lead fields and no
 * account at all. {{Sender First Name}}, {{Sender Full Name}}, {{Sender Occupation}}, {{Sender Current Company}} and, in the follow-up, {{company}}
 * therefore came out empty. Every path that personalises a LinkedIn message now builds both sides here, from the real column names.
 */
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

export type SenderContext = {
    name: string;
    firstName: string;
    lastName: string;
    occupation: string;
    headline: string;
    currentCompany: string;
    location: string;
    timeAtCurrentCompany: string;
};

/** The connected LinkedIn account (a `linkedin_accounts` row). */
export function senderContext(row: any): SenderContext {
    const name = s(row?.account_name) || [s(row?.first_name), s(row?.last_name)].filter(Boolean).join(" ") || s(row?.name);
    const parts = name.split(/\s+/).filter(Boolean);
    return {
        name,
        firstName: s(row?.first_name) || parts[0] || "",
        lastName: s(row?.last_name) || parts.slice(1).join(" "),
        occupation: s(row?.occupation),
        headline: s(row?.headline),
        currentCompany: s(row?.current_company ?? row?.currentCompany),
        location: s(row?.location),
        timeAtCurrentCompany: s(row?.time_at_current_company),
    };
}

/** A lead (a `leads` row). */
export function leadContext(row: any) {
    return {
        firstName: s(row?.first_name),
        lastName: s(row?.last_name),
        fullName: s(row?.name) || [s(row?.first_name), s(row?.last_name)].filter(Boolean).join(" "),
        name: s(row?.name),
        company: s(row?.company),
        currentCompany: s(row?.current_company),
        occupation: s(row?.occupation),
        headline: s(row?.headline),
        location: s(row?.location),
        timeAtCurrentCompany: s(row?.time_at_current_company),
        role: s(row?.role),
    };
}
