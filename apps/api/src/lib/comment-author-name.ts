/**
 * Who a feed comment may address by name: the post's author, by their real first name, or nobody.
 *
 * 2026-11-18: the comment writer was never told who wrote the post, so it invented a name to sound personal ("Mike, you highlight..." on a post
 * by Desmond Clark: 8 of one customer's 26 posted comments opened with "Mike,"). Now the writer gets the author's name as data and one rule,
 * and every comment is checked before it is posted: an opening that names someone other than the author is removed.
 */

export type CommentAuthor = {
    fullName: string;
    firstName: string | null;
    isCompany: boolean;
    /** the LinkedIn member id (ACoAA...) a mention needs, from the post's author urn; null when the post does not carry it */
    providerId?: string | null;
};

const HONORIFICS = /^(dr|mr|mrs|ms|miss|prof|sir|er|ca|adv)\.?$/i;

/** A display name as it may appear in a comment: "DESMOND" -> "Desmond". */
function displayCase(word: string): string {
    return word === word.toUpperCase() ? word.charAt(0) + word.slice(1).toLowerCase() : word;
}

/** The first name of a LinkedIn display name, or null when there is none to use ("Dr.Elyazia Al Qubaisi" -> "Elyazia", "Christopher M." -> "Christopher"). */
export function firstNameOf(name: string | null | undefined): string | null {
    const words = String(name ?? "").replace(/[()[\]{}"“”<>]/g, " ").split(/[\s.]+/).map((w) => w.trim()).filter(Boolean);
    for (const w of words) {
        if (HONORIFICS.test(w)) continue;
        const letters = w.replace(/[^\p{L}'’-]/gu, "");
        if (letters.length >= 2) return displayCase(letters);
    }
    return null;
}

/** The author of a parsed feed post (lib/feed-post-parser.ts): a company page has no first name to use. */
export function commentAuthorOf(post: { author_name?: unknown; author?: unknown; author_urn?: unknown; profile_url?: unknown }): CommentAuthor {
    const fullName = String(post.author_name ?? post.author ?? "").replace(/[<>]/g, "").trim().slice(0, 80);
    const urn = String(post.author_urn ?? "");
    const isCompany = /company/i.test(urn) || /linkedin\.com\/company\//i.test(String(post.profile_url ?? ""));
    const member = urn.match(/(?:fsd_profile|profile|member):(ACo[A-Za-z0-9_-]{8,})/);
    return { fullName, firstName: isCompany ? null : firstNameOf(fullName), isCompany, providerId: !isCompany && member ? member[1] : null };
}

/** The part of the writer's instructions about names. The author's name itself goes in the user message as data (authorBlock). */
export const NAME_RULE =
    "NAMES: the post's author is given in the <author> tag. If you address the author, use only the first name given there. If no first name is given, do not address anyone by name. Never use any other name to address anyone, and never invent a name.";

/** The author as data for the user message. */
export function authorBlock(a: CommentAuthor): string {
    if (a.isCompany) return `<author>${a.fullName || "a company page"} (a company page: no first name)</author>`;
    if (!a.firstName) return "<author>unknown (no first name)</author>";
    return `<author>${a.fullName} (first name: ${a.firstName})</author>`;
}

/** Capitalised words that often open a sentence with a comma and are not names: never treated as a greeting. */
const NOT_NAMES = new Set(
    (
        "honestly interesting interestingly totally agreed agree absolutely yes yeah yep no nope exactly true well also plus however indeed sure actually love great nice " +
        "fair right wow oh hmm ok okay so and but funny curious spot solid strong good smart brilliant fascinating respect same definitely clearly ironically " +
        "surprisingly frankly personally today here this that these those in on at for from when if as with without after before since because although though " +
        "while yet still now then again otherwise similarly likewise meanwhile moreover besides overall ultimately basically essentially truly really seriously " +
        "literally thanks thank congrats congratulations wait look listen fun quick one two three first second third finally lastly sadly luckily hopefully " +
        "admittedly granted bold big huge key yes, true, powerful important real classic simple"
    ).split(/[\s,]+/).filter(Boolean),
);

const OPENING = /^\s*(?:([Hh]i|[Hh]ey|[Hh]ello|[Dd]ear)\s+)?([\p{Lu}][\p{L}'’-]*)(?:\s+[\p{Lu}][\p{L}'’.-]*)?\s*[,!:]\s+/u;

/**
 * Removes an opening that addresses someone other than the post's author ("Mike, you highlight..." on Desmond's post -> "You highlight...").
 * The author's own first name is kept, and so are ordinary opening words ("Honestly, ..."). Pure.
 */
export function fixCommentSalutation(comment: string, author: CommentAuthor): string {
    const m = comment.match(OPENING);
    if (!m) return comment;
    const greeting = m[1];
    const name = m[2];
    if (!greeting && NOT_NAMES.has(name.toLowerCase())) return comment;
    if (author.firstName && name.toLowerCase() === author.firstName.toLowerCase()) return comment;
    const rest = comment.slice(m[0].length);
    if (!rest.trim()) return comment;
    return rest.charAt(0).toUpperCase() + rest.slice(1);
}

// ------------------------------------------------------------------------------------------------- tagging the author (opt-in)

/** Opening words that read naturally in lower case after a mention ("Desmond Clark, you highlight..."). Anything else keeps its case. */
const LOWERABLE = new Set(["you", "your", "you're", "you’re", "you've", "you’ve", "you'd", "you’d", "the", "this", "that", "these", "those", "what", "how", "why", "when", "if", "it", "it's", "it’s", "its", "great", "interesting", "curious", "love", "really", "totally", "agreed", "honestly", "spot", "solid", "strong", "such", "so", "having", "seeing", "reading"]);

export type AuthorMention = { text: string; mentions: { name: string; profile_id: string }[] };

/**
 * The comment with a LinkedIn mention of the post's author at the start, in Unipile's shape: `{{0}}` in the text points at mentions[0]
 * ({ name, profile_id }). Null when the author cannot be tagged (a company page, or no member id on the post). Placeholders the model may
 * have written are removed first, so only ours is ever sent. An opening that already greets the author by first name becomes the mention.
 */
export function withAuthorMention(comment: string, author: CommentAuthor): AuthorMention | null {
    if (author.isCompany || !author.providerId || !author.fullName) return null;
    const clean = comment.replace(/\{\{\s*\d+\s*\}\}/g, "").replace(/[ \t]{2,}/g, " ").trim();
    if (!clean) return null;
    let rest = clean;
    let greeting = "";
    const m = clean.match(OPENING);
    if (m && author.firstName && m[2].toLowerCase() === author.firstName.toLowerCase()) {
        greeting = m[1] ? `${m[1]} ` : "";
        rest = clean.slice(m[0].length);
    }
    const firstWord = (rest.match(/^[^\s,.!?:;]+/)?.[0] ?? "").toLowerCase();
    if (LOWERABLE.has(firstWord)) rest = rest.charAt(0).toLowerCase() + rest.slice(1);
    return { text: `${greeting}{{0}}, ${rest}`, mentions: [{ name: author.fullName, profile_id: author.providerId }] };
}

/** The comment as a person reads it on LinkedIn: the mention shown as the author's name. */
export const mentionDisplayText = (m: AuthorMention): string => m.text.replace("{{0}}", m.mentions[0]?.name ?? "");

/**
 * Posts a feed comment through Unipile (POST /api/v1/posts/{id}/comments). With `tagAuthor` and a taggable author the comment carries a
 * mention; when Unipile refuses that request as invalid (400 or 422) the same comment is posted once more without the mention, so a tag can
 * never cost the comment. Any other failure is not retried (it may have gone through). Never throws.
 */
export async function postFeedComment(a: {
    apiUrl: string; apiKey: string; socialId: string; accountId: string; text: string; author: CommentAuthor; tagAuthor: boolean; log?: any;
    fetchImpl?: typeof fetch;
}): Promise<{ posted: boolean; text: string; tagged: boolean; error?: string; status?: number }> {
    const doFetch = a.fetchImpl ?? fetch;
    const send = (body: Record<string, unknown>) =>
        doFetch(`${a.apiUrl}/api/v1/posts/${encodeURIComponent(a.socialId)}/comments`, {
            method: "POST",
            headers: { accept: "application/json", "content-type": "application/json", "X-API-KEY": a.apiKey },
            body: JSON.stringify({ account_id: a.accountId, ...body }),
        });
    try {
        const mention = a.tagAuthor ? withAuthorMention(a.text, a.author) : null;
        if (mention) {
            const res = await send({ text: mention.text, mentions: mention.mentions });
            if (res.ok) return { posted: true, text: mentionDisplayText(mention), tagged: true };
            if (res.status !== 400 && res.status !== 422) return { posted: false, text: a.text, tagged: false, error: `Comment API error: ${res.status}`, status: res.status };
            a.log?.warn?.({ status: res.status, post_id: a.socialId }, "[ACTION_FEED_AUTO] The author tag was not accepted, posting the comment without it");
        }
        const res = await send({ text: a.text });
        if (res.ok) return { posted: true, text: a.text, tagged: false };
        return { posted: false, text: a.text, tagged: false, error: `Comment API error: ${res.status}`, status: res.status };
    } catch (err: any) {
        return { posted: false, text: a.text, tagged: false, error: `Comment fetch error: ${err?.message ?? err}` };
    }
}
