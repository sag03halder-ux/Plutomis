/**
 * The {{deck_link}} message variable: the pure part (no database, no network), shared by the personaliser and every sender.
 *
 * {{deck_link}} is replaced at send time with a share link to the workspace's Raise pitch deck, one link per lead (services/funding-raise/deck-link.service.ts).
 * It is the only variable that can be missing in a way a blank would make worse ("Here is our deck: ."), so it never falls back to an empty string and a
 * message that still holds the token is never sent: the personaliser throws DeckLinkUnavailableError and each sender holds the message (the step stays due
 * and is tried again on the next tick, exactly as a follow-up that is "waiting" is). Nothing here changes a limit, a cap or a working-hours rule.
 */
import { normaliseVariables } from "./normalise-variables.js";

export const DECK_LINK_TOKEN = "{{deck_link}}";
/** What the editors count a {{deck_link}} as when they check the length of a text (a share link is about this long). */
export const DECK_LINK_LENGTH = 75;

const TOKEN_RE = /\{\{deck_link\}\}/i;

/** True when the text holds the variable in any spelling the editor or an AI can produce ({deck_link}, {{ Deck Link }}, ...). Pure. */
export function usesDeckLink(text: unknown): boolean {
    return typeof text === "string" && text.includes("{") && TOKEN_RE.test(normaliseVariables(text));
}

export type DeckLinkReason = "no_deck" | "link_failed" | "no_resolver";

/** Raised when a text uses {{deck_link}} and no usable link can be made. The sender holds the message; it is never sent with the token in it. */
export class DeckLinkUnavailableError extends Error {
    readonly reason: DeckLinkReason;
    constructor(reason: DeckLinkReason, message?: string) {
        super(message ?? (reason === "no_deck" ? "This message uses {{deck_link}} but the workspace has no pitch deck. Upload one on the Raise profile." : "The pitch deck link could not be made for this lead."));
        this.name = "DeckLinkUnavailableError";
        this.reason = reason;
    }
}

export const isDeckLinkUnavailable = (err: unknown): err is DeckLinkUnavailableError => err instanceof DeckLinkUnavailableError;

/** The last line of defence before a send: the text still holds the token (the personaliser failed, or the text never went through it). Pure. */
export function hasUnresolvedDeckLink(...texts: Array<unknown>): boolean {
    return texts.some((t) => usesDeckLink(t));
}

/**
 * Gives the link for one lead. Called at most once per message (the personaliser asks only when the text uses the variable). `shared` is set after a
 * successful call when the workspace was at its active link cap and the ONE shared workspace link was used instead of a link of its own.
 */
export type DeckLinkResolver = (() => Promise<string>) & { shared?: boolean };
