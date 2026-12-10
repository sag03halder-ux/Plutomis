/**
 * "Where is this template used?" without a template id on campaign steps: campaigns copy the template's text, so a step whose saved
 * text equals the template's text (ignoring markup and spacing) was written from it. Pure and tested.
 */

const ENTITIES: Record<string, string> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

/** Text of a stored message with markup, entities and runs of whitespace removed. */
export function normalizeMessage(raw: unknown): string {
    if (typeof raw !== "string") return "";
    return raw
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m)
        .replace(/\s+/g, " ")
        .trim();
}

/** Every string inside a stored value: the string itself, or all strings of a JSON array/object kept as text. */
export function collectStrings(raw: unknown, depth = 0): string[] {
    if (raw === null || raw === undefined || depth > 4) return [];
    if (typeof raw === "string") {
        const t = raw.trim();
        if ((t.startsWith("[") || t.startsWith("{")) && t.length > 1) {
            try {
                return collectStrings(JSON.parse(t), depth + 1);
            } catch {
                return [raw];
            }
        }
        return [raw];
    }
    if (Array.isArray(raw)) return raw.flatMap((x) => collectStrings(x, depth + 1));
    if (typeof raw === "object") return Object.values(raw as Record<string, unknown>).flatMap((x) => collectStrings(x, depth + 1));
    return [];
}

export const CAMPAIGN_TEXT_COLUMNS = [
    ["message_template", "connection_note"],
    ["follow_up_messages", "follow_up"],
    ["inmail_body", "inmail"],
    ["inmail_message", "inmail"],
    ["email_follow_up_messages", "email_follow_up"],
] as const;

export type CampaignStep = (typeof CAMPAIGN_TEXT_COLUMNS)[number][1];

/** The steps of a campaign row whose text equals the template text. */
export function matchingSteps(campaign: Record<string, unknown>, templateMessage: string): CampaignStep[] {
    const want = normalizeMessage(templateMessage);
    if (want.length < 3) return [];
    const found = new Set<CampaignStep>();
    for (const [column, step] of CAMPAIGN_TEXT_COLUMNS) {
        if (collectStrings(campaign[column]).some((s) => normalizeMessage(s) === want)) found.add(step);
    }
    return [...found];
}
