/**
 * The {{deck_link}} resolver the senders pass to the personaliser (see lib/deck-link.ts for the rules). One share link per LEAD of the workspace:
 * linkForLead (deck.service.ts) reuses the lead's active link or makes one that expires after 30 days; the view count is the link's own, so a view shows
 * up in the Raise profile like any other link. No token logic lives here.
 *
 * Failure cases (all throw DeckLinkUnavailableError, so the message is held and never sent with the token in it):
 *   no deck uploaded, the deck file deleted, or the Funding suite off for the workspace (its public page would answer 404)   -> "no_deck"
 *   the lead is not in this workspace or the database failed                                                                 -> "link_failed"
 * At the active-link cap (1000, unchanged) the message is NOT held: the workspace's one shared link is used (see linkForLead).
 */
import { CrmError } from "../crm/common.js";
import { DeckLinkUnavailableError, type DeckLinkResolver } from "../../lib/deck-link.js";
import { fundingSuiteEnabled } from "./flag.js";
import { linkForLead, linkPath } from "./deck.service.js";

/** The public origin of the web app, the same source the other emailed links use (APP_URL, first entry; the production default is the app host). */
export const appOrigin = () => (process.env.APP_URL || "http://localhost:3000").split(",")[0]!.trim().replace(/\/+$/, "");

export const publicDeckUrl = (token: string) => `${appOrigin()}${linkPath(token)}`;

type Log = { warn?: (...a: any[]) => void; info?: (...a: any[]) => void };

export function deckLinkResolver(workspaceId: string | null | undefined, leadId: string | null | undefined, log?: Log): DeckLinkResolver {
    let cached: Promise<string> | null = null;
    const resolver: DeckLinkResolver = () => (cached ??= resolveOnce(workspaceId, leadId, log, (shared) => { resolver.shared = shared; }));
    return resolver;
}

async function resolveOnce(workspaceId: string | null | undefined, leadId: string | null | undefined, log: Log | undefined, report: (shared: boolean) => void): Promise<string> {
    if (!workspaceId || !leadId) throw new DeckLinkUnavailableError("link_failed");
    if (!fundingSuiteEnabled(workspaceId)) throw new DeckLinkUnavailableError("no_deck");
    try {
        const { link, shared } = await linkForLead(workspaceId, leadId);
        report(shared);
        if (shared) log?.info?.({ workspace_id: workspaceId, lead_id: leadId }, "[DECK_LINK] Workspace is at its active link cap: using the shared workspace link");
        return publicDeckUrl(link.token);
    } catch (err) {
        if (err instanceof CrmError && err.code === "no_deck") throw new DeckLinkUnavailableError("no_deck");
        log?.warn?.({ err: (err as Error)?.message, workspace_id: workspaceId, lead_id: leadId }, "[DECK_LINK] Could not make the deck link");
        throw new DeckLinkUnavailableError("link_failed");
    }
}
