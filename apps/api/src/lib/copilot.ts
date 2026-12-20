/**
 * Constants and pure rules of Pluto (migration 69): the name, the modes per domain, the daily budget range and the page context it is given.
 * Shared by the settings service, the chat route, the prompt and the tests. Nothing here touches the database.
 */
import { ENTITY_TYPES } from "@plutomis/shared-constants";

export const COPILOT_DEFAULT_NAME = "Pluto";
export const COPILOT_NAME_MAX = 24;
/** letters, digits, spaces and a few separators: the name is placed in prompts and headers, so it never carries markup or control characters */
export const COPILOT_NAME_RE = /^[\p{L}\p{N} _.'-]+$/u;

export const COPILOT_BUDGET = { min: 20, max: 5000, default: 300 } as const;

/** The domains Pluto edits in. Each has a mode: ask (every edit waits for a Confirm card) or suggest (default). */
export const COPILOT_DOMAINS = ["leads", "campaigns", "templates", "docs", "bot_booking", "setup"] as const;
export type CopilotDomain = (typeof COPILOT_DOMAINS)[number];
export const COPILOT_MODES = ["ask", "suggest"] as const;
export type CopilotMode = (typeof COPILOT_MODES)[number];
export const COPILOT_DOMAIN_LABELS: Record<CopilotDomain, string> = {
    leads: "Lead sheets", campaigns: "Campaigns", templates: "Templates", docs: "Docs and SOPs", bot_booking: "Reply bot and booking", setup: "Business profile and content automation",
};

export type CopilotSettings = {
    name: string;
    enabled: boolean;
    daily_call_budget: number;
    modes: Record<CopilotDomain, CopilotMode>;
    ai_marking: boolean;
    /** "Efficient mode" (migration 107): Pluto sends the model fewer tokens per step. Off by default; the server can still switch it off for everyone (AGENT_TOKEN_DIET=off). */
    efficient_mode: boolean;
    revision: number;
    exists: boolean;
};

export const defaultCopilotSettings = (): CopilotSettings => ({
    name: COPILOT_DEFAULT_NAME,
    enabled: true,
    daily_call_budget: COPILOT_BUDGET.default,
    modes: Object.fromEntries(COPILOT_DOMAINS.map((d) => [d, "suggest"])) as Record<CopilotDomain, CopilotMode>,
    ai_marking: true,
    efficient_mode: false,
    revision: 0,
    exists: false,
});

export function parseModes(raw: unknown): Record<CopilotDomain, CopilotMode> {
    const out = defaultCopilotSettings().modes;
    let obj: any = raw;
    if (typeof raw === "string") {
        try {
            obj = JSON.parse(raw);
        } catch {
            obj = null;
        }
    }
    if (obj && typeof obj === "object") for (const d of COPILOT_DOMAINS) if (obj[d] === "ask" || obj[d] === "suggest") out[d] = obj[d];
    return out;
}

// ---- page context ---------------------------------------------------------------------------------------------------------------------

/** The screens Pluto can be told it is on. A closed list: a page name is never free text. */
export const PAGE_NAMES = [
    "dashboard", "campaigns", "campaign", "lead_sheets", "lead_sheet", "people", "lead", "templates", "docs", "doc", "bot", "booking", "calendar", "funnel", "tasks", "messages",
    "meeting_notes", "settings", "business_profile", "content_automation", "posts", "files", "copilot", "other",
] as const;
export type PageName = (typeof PAGE_NAMES)[number];

/** What the browser sends: where the person is and which record is open. Structured fields only, never page text. */
export type PageContext = { page: PageName; entity_type?: string | null; entity_id?: string | null; entity_label?: string | null };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Cleans a context from the browser. Anything that is not on the closed lists is dropped (Pluto is simply not told). */
export function sanitizePageContext(input: any): PageContext | null {
    if (!input || typeof input !== "object") return null;
    const page = (PAGE_NAMES as readonly string[]).includes(input.page) ? (input.page as PageName) : "other";
    const out: PageContext = { page };
    if (typeof input.entity_type === "string" && (ENTITY_TYPES as readonly string[]).includes(input.entity_type) && typeof input.entity_id === "string" && ID_RE.test(input.entity_id)) {
        out.entity_type = input.entity_type;
        out.entity_id = input.entity_id;
    }
    return out;
}

/** The block added to the system prompt. Only the closed page name and a verified record id appear in it. */
export function pageContextBlock(ctx: PageContext | null, verified: { label?: string | null; status?: string | null } | null): string {
    if (!ctx) return "";
    const lines = [`The person is on the "${ctx.page}" screen.`];
    if (ctx.entity_type && ctx.entity_id) {
        lines.push(`They have this ${ctx.entity_type} open: id ${ctx.entity_id}${verified?.label ? `, named ${JSON.stringify(String(verified.label).slice(0, 80))}` : ""}${verified?.status ? `, status ${verified.status}` : ""}. "this", "here" and "it" mean this record. Use the id with your tools; read the record with a tool before you rely on what it says.`);
    }
    return `\n\nPAGE CONTEXT (structured, from the app, not from the person's text):\n- ${lines.join("\n- ")}`;
}
