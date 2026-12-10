/**
 * The warm intro draft: two pieces of text for the founder to read, edit, copy and send themselves. Nothing is stored and nothing is sent.
 * The prompt carries ONLY facts Plutomis holds: the founder's business profile (what we do, offer), the investor and fund, the connector and why
 * they are a route, and the fund's most common portfolio sector. No traction, numbers or customers are ever supplied, and the model is told not to
 * invent any. The model call is injected (the route passes the existing `groqChatJson` from services/ai/groq.ts; provider wiring is not touched here).
 */
import { queryOne } from "@plutomis/db";
import { badRequest, notFound, type CrmContext } from "../crm/common.js";
import { introPathForLead, type IntroRoute } from "./intro-path.js";

export interface IntroDraft {
    message_to_connector: string;
    forwardable_blurb: string;
    connector: { lead_id: string; name: string; why: string };
    /** true when the business profile says nothing about the company: the draft is generic and the panel suggests filling the profile */
    missing_profile: boolean;
}

export type DraftLlm = (options: { prompt: string; temperature?: number; maxTokens?: number }) => Promise<unknown>;

export interface DraftFacts {
    founderWhat: string;
    investor: string;
    investorTitle: string | null;
    fund: string;
    connector: string;
    why: string;
    sector: string | null;
}

// ---- text hygiene ---------------------------------------------------------------------------------------------------------------------

/** Product rule: no em or en dashes in anything we write for the user. */
export function noDashes(text: string): string {
    return String(text ?? "")
        .replace(/(\d)\s*[–—]\s*(\d)/g, "$1-$2")
        .replace(/\s*[–—]\s*/g, ", ")
        .replace(/\s+,/g, ",")
        .replace(/,\s*,/g, ",")
        .replace(/[‐‑]/g, "-")
        .trim();
}

/** One line of untrusted text (a LinkedIn name, a profile field) made safe to put inside the prompt. */
export function oneLine(value: unknown, max: number): string {
    return noDashes(String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/"""/g, "'").replace(/\s{2,}/g, " ")).slice(0, max);
}

const PLACEHOLDER = /\[[^\]\n]{1,80}\]|\{\{[^}]*\}\}|<[^>\n]{1,40}>|\bTODO\b|\bXXX\b/;
export const hasPlaceholder = (s: string) => PLACEHOLDER.test(s);

// ---- the prompt -----------------------------------------------------------------------------------------------------------------------

export function buildDraftPrompt(f: DraftFacts): string {
    const what = f.founderWhat.trim();
    return [
        "You write short, honest LinkedIn messages for a startup founder who wants a warm introduction to an investor. Reply with JSON only.",
        "",
        "Facts you may use. Use nothing else and invent nothing: no numbers, traction, customers, revenue, funding, titles or past deals.",
        `- What the founder's company does: ${what || "(the founder has not described it: say only that they are raising, and keep it general)"}`,
        `- The investor: ${f.investor}${f.investorTitle ? `, ${f.investorTitle}` : ""}, at ${f.fund}`,
        `- The person the founder would ask for an introduction: ${f.connector}`,
        `- Why this person is a good route: ${f.why}`,
        f.sector ? `- The sector ${f.fund} backs most often: ${f.sector}` : "",
        "",
        "Return a JSON object with exactly these two keys:",
        `  "message_to_connector": the message the founder sends to ${f.connector}. 3 to 5 short sentences. Friendly and specific about why ${f.connector} was picked. Ask for one clear favour (an introduction to ${f.investor}) and make it easy to say no. No flattery, no hype.`,
        `  "forwardable_blurb": a short note ${f.connector} can forward to ${f.investor} as it is, written by the founder in the first person. 3 to 4 sentences: what the company does (only from the facts above), why ${f.fund} might care, and the ask (a short call).`,
        "",
        "Rules: plain words. No emojis. No em dashes or en dashes. No placeholders in square brackets or braces. No signature or sign-off name. Never guess anyone's pronouns: use names. Do not say an AI wrote it.",
    ]
        .filter((l) => l !== "")
        .join("\n");
}

// ---- the draft ------------------------------------------------------------------------------------------------------------------------

const clip = (v: unknown, n: number) => (typeof v === "string" ? noDashes(v).replace(/^["']|["']$/g, "").trim().slice(0, n) : "");

export const incomplete = () => Object.assign(new Error("The draft came back incomplete, please try again"), { statusCode: 503, code: "draft_incomplete" });

/** The routes that name a person the founder could ask (not the direct connection, not the shared-connection count). */
export const usableConnectors = (routes: IntroRoute[]) => routes.filter((r) => (r.kind === "portfolio_founder" || r.kind === "colleague") && !!r.lead_id);

export async function introDraft(ctx: CrmContext, leadId: string, connectorLeadId: string | null | undefined, llm: DraftLlm): Promise<IntroDraft> {
    const path = await introPathForLead(ctx, leadId);
    if (!path.investor) throw notFound("Investor");
    const usable = usableConnectors(path.routes);
    const route = connectorLeadId ? usable.find((r) => r.lead_id === connectorLeadId) : usable[0];
    if (!route) {
        throw badRequest(
            connectorLeadId
                ? "That person is not one of the routes to this investor"
                : "No connected portfolio founder or colleague of this fund was found yet, so there is nobody to ask for an introduction",
        );
    }
    const profile = await queryOne<any>("SELECT what_we_do, offer_summary FROM business_profiles WHERE workspace_id = ? LIMIT 1", [ctx.workspaceId]).catch(() => null);
    const founderWhat = oneLine(profile?.what_we_do || profile?.offer_summary || "", 600);

    const out = (await llm({
        prompt: buildDraftPrompt({
            founderWhat,
            investor: oneLine(path.investor_person?.name ?? path.lead.name, 120),
            investorTitle: path.investor_person?.title ? oneLine(path.investor_person.title, 120) : null,
            fund: oneLine(path.fund.name, 120),
            connector: oneLine(route.name ?? "", 120) || "your contact",
            why: oneLine(route.why, 300),
            sector: path.portfolio.top_sector ? oneLine(path.portfolio.top_sector, 60) : null,
        }),
        temperature: 0.4,
        maxTokens: 900,
    })) as any;

    const message = clip(out?.message_to_connector, 1500);
    const blurb = clip(out?.forwardable_blurb, 1500);
    if (!message || !blurb || hasPlaceholder(message) || hasPlaceholder(blurb)) throw incomplete();
    return { message_to_connector: message, forwardable_blurb: blurb, connector: { lead_id: String(route.lead_id), name: route.name ?? "", why: route.why }, missing_profile: !founderWhat };
}

// ---- per workspace hourly limit (same shape as the ICP suggestion route in routes/lead-sheets) ----------------------------------------

export const DRAFT_LIMIT = 20;
export const DRAFT_WINDOW_MS = 60 * 60 * 1000;
const hits = new Map<string, number[]>();

/** Records one draft for the workspace and says whether it is allowed. */
export function allowDraft(workspaceId: string, now = Date.now()): boolean {
    const recent = (hits.get(workspaceId) ?? []).filter((t) => now - t < DRAFT_WINDOW_MS);
    if (recent.length >= DRAFT_LIMIT) {
        hits.set(workspaceId, recent);
        return false;
    }
    recent.push(now);
    hits.set(workspaceId, recent);
    return true;
}

export function resetDraftLimit() {
    hits.clear();
}
