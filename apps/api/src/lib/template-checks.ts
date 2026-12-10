/**
 * The checks the Message Library runs on a template, on the server: the same rules as sitev2 lib/template-variables.ts (checkTemplate, channelLimit),
 * so Xupy's create_template and update_template stop on exactly what the editor marks as an error. Pure.
 * Errors block a save (text over the channel limit, an unknown variable, a stray bracket); warnings and info are returned to the caller.
 */

import { DECK_LINK_LENGTH } from "./deck-link.js";

export const TEMPLATE_TYPES = ["connection_request", "follow_up", "meeting", "sales", "email", "inmail"] as const;
export type TemplateType = (typeof TEMPLATE_TYPES)[number];

const ACCEPTED_TOKENS = new Set<string>(["{company}", "{deck_link}", "{first_name}", "{full_name}", "{headline}", "{last_name}", "{location}", "{name}", "{occupation}", "{{company}}", "{{deck_link}}", "{{first_name}}", "{{full_name}}", "{{headline}}", "{{last_name}}", "{{lead company name}}", "{{lead company}}", "{{lead current company name}}", "{{lead first name}}", "{{lead full name}}", "{{lead headline}}", "{{lead job title}}", "{{lead last name}}", "{{lead name}}", "{{lead time at company}}", "{{location}}", "{{name}}", "{{occupation}}", "{{sender current company}}", "{{sender first name}}", "{{sender full name}}", "{{sender last name}}", "{{sender location}}", "{{sender occupation}}", "{{sender time at company}}"]);
const PICKER_TOKENS: string[] = ["{{first_name}}", "{{last_name}}", "{{full_name}}", "{{company}}", "{{headline}}", "{{occupation}}", "{{location}}", "{{Sender First Name}}", "{{Sender Last Name}}", "{{Sender Full Name}}", "{{Sender Occupation}}", "{{Sender Current Company}}", "{{deck_link}}"];

export const isAcceptedToken = (raw: string) => ACCEPTED_TOKENS.has(raw.toLowerCase());

export interface ChannelLimit { hard: number; soft?: number; softNote?: string; subjectHard?: number; label: string }

export function channelLimit(type: string | null | undefined): ChannelLimit {
    switch (type) {
        case "connection_request": return { hard: 300, soft: 200, softNote: "Free LinkedIn accounts allow 200 characters", label: "connection note" };
        case "inmail": return { hard: 1900, subjectHard: 200, label: "InMail body" };
        case "email": return { hard: 20000, subjectHard: 200, label: "email body" };
        default: return { hard: 8000, label: "LinkedIn message" };
    }
}

export type CheckLevel = "error" | "warn" | "info";
export interface Check { id: string; level: CheckLevel; message: string; fix?: { from: string; to: string } }

const TOKEN_RE = /\{\{[^{}]+\}\}|\{[^{}\n]{1,40}\}/g;

function closest(raw: string): string | null {
    const norm = (t: string) => t.toLowerCase().replace(/^\{+|\}+$/g, "").replace(/[\s-]+/g, "_");
    const key = norm(raw);
    const flat = PICKER_TOKENS.map((t) => ({ t, k: norm(t) }));
    const exact = flat.find((x) => x.k === key || x.k === key.replace(/^lead_/, ""));
    if (exact) return exact.t;
    const camel = key.replace(/([a-z])([A-Z])/g, "$1_$2");
    return flat.find((x) => x.k.replace(/_/g, "") === key.replace(/_/g, "") || x.k.replace(/_/g, "") === camel.replace(/_/g, ""))?.t ?? null;
}

export function checkTemplate(input: { message: string; subject?: string | null; type: string }): Check[] {
    const { message, type } = input;
    const out: Check[] = [];
    const limit = channelLimit(type);
    // a {{deck_link}} (or {deck_link}) is replaced by a share link of about DECK_LINK_LENGTH characters: count it as that, as the editor's counter does
    const len = message.replace(/\{\{\s*deck_link\s*\}\}|\{\s*deck_link\s*\}/gi, "x".repeat(DECK_LINK_LENGTH)).length;
    if (len > limit.hard) out.push({ id: "length", level: "error", message: `Over the ${limit.label} limit by ${len - limit.hard} characters. It will be cut off when sent.` });
    else if (limit.soft && len > limit.soft) out.push({ id: "length-soft", level: "warn", message: `${limit.softNote}. This is ${len}.` });
    if (input.subject && limit.subjectHard && input.subject.length > limit.subjectHard) out.push({ id: "subject", level: "error", message: `The subject is over ${limit.subjectHard} characters.` });
    if ((type === "inmail" || type === "email") && !(input.subject ?? "").trim()) out.push({ id: "subject-missing", level: "warn", message: "Add a subject: this channel sends one." });
    const seen = new Set<string>();
    for (const m of message.matchAll(TOKEN_RE)) {
        const raw = m[0];
        if (seen.has(raw.toLowerCase())) continue;
        seen.add(raw.toLowerCase());
        if (/^\{\{AI:/i.test(raw) || isAcceptedToken(raw)) {
            if (/^\{[a-z_]+\}$/i.test(raw)) out.push({ id: `single-${raw}`, level: "info", message: `${raw} works, but {{${raw.slice(1, -1)}}} is the standard form.`, fix: { from: raw, to: `{{${raw.slice(1, -1)}}}` } });
            continue;
        }
        const near = closest(raw);
        if (/^\{\{lead location\}\}$/i.test(raw)) out.push({ id: `unsupported-${raw}`, level: "error", message: `${raw} is not replaced when sending. Use {{location}}.`, fix: { from: raw, to: "{{location}}" } });
        else out.push({ id: `unknown-${raw}`, level: "error", message: near ? `${raw} is not a known variable. Did you mean ${near}?` : `${raw} is not a known variable. It would be sent as written.`, ...(near ? { fix: { from: raw, to: near } } : {}) });
    }
    const stripped = message.replace(TOKEN_RE, "");
    if (/\{\{|\}\}/.test(stripped) || /[{}]/.test(stripped)) out.push({ id: "brackets", level: "error", message: "There is a stray bracket in the text. A variable needs both opening and closing braces." });
    if (/—/.test(message)) out.push({ id: "emdash", level: "info", message: "The text has a long dash. Some readers take it as a sign of generated text." });
    if (type === "connection_request" && /https?:\/\/|www\./i.test(message)) out.push({ id: "url", level: "warn", message: "Links in a connection note can hold back the request." });
    return out;
}

export const templateErrors = (checks: Check[]) => checks.filter((c) => c.level === "error");
