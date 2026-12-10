// Words that make up widget and menu lines ("Like", "Save", "Search", "Log in", "12 reactions"). A line or element is boilerplate
// only when it consists of nothing else: the same words inside a sentence ("likely", "research", "Like many founders") are text.
const WIDGET_WORD = "(?:likes?|unicorns?|exploding head|raised hands|fires?|boosts?|saves?|bookmarks?|comments?|share|reactions?|search|subscribe|log in|sign up|create account|home|menu|follow|reply)";
const WIDGET_SEP = "[ \\t\\u00b7\\u2022|,/]+";
const WIDGET_LINE = new RegExp(`^[ \\t]*(?:\\d+${WIDGET_SEP})*${WIDGET_WORD}(?:${WIDGET_SEP}(?:${WIDGET_WORD}|\\d+))*[ \\t]*$`, "gim");
// A run of two or more capitalised reaction buttons, as dev.to prints them ("Like Unicorn Exploding Head Raised Hands Fire 12 reactions").
const REACTION = "(?:Like|Unicorn|Exploding Head|Raised Hands|Fire|Boost|Save)";
const REACTION_RUN = new RegExp(`\\b${REACTION}(?:[ \\t\\u00b7\\u2022|]+${REACTION}\\b)+(?:[ \\t]+\\d+[ \\t]+reactions?)?`, "g");
// Tags that end a line of text. Inline tags (b, i, em, a, span, code...) are replaced by a space so a bolded "like" stays in its sentence.
const BLOCK_TAG = /<\/?(?:p|div|li|ul|ol|br|hr|h[1-6]|tr|td|th|table|button|section|article|blockquote|pre|form|label|figure|details|summary|dl|dt|dd|main|nav|header|footer|aside|input)\b[^>]*>/gi;
/**
 * Strip navigation menus, cookie banners, social links, and other boilerplate
 * that inflates token count without adding signal. Keeps paragraphs with real content.
 * Used by both the AI analyzer (for prompts) and aggregation (for stored summaries).
 *
 * Boilerplate is removed per line, after tags are turned into line breaks and before whitespace is collapsed: a line that
 * starts with a short call to action ("Log in", "More from ...") or that is made only of widget words is dropped, and fixed
 * phrases ("Share to LinkedIn", "Copy link") are cut out on their own. Nothing is deleted "to the end of the line" from a
 * word that can appear in a normal sentence, so "likely", "research" or "Like many founders" survive.
 */
export function stripArticleBoilerplate(htmlOrText) {
    return htmlOrText
        // Remove ALL structural blocks: nav, header, footer, sidebar, section, main
        .replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, "\n")
        .replace(/<header[^>]*>[\s\S]*?<\/header>/gi, "\n")
        .replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, "\n")
        .replace(/<aside[^>]*>[\s\S]*?<\/aside>/gi, "\n")
        .replace(/<section[^>]*>[\s\S]*?<\/section>/gi, "\n")
        .replace(/<main[^>]*>[\s\S]*?<\/main>/gi, "\n")
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
        .replace(/<!--[\s\S]*?-->/g, "")
        // Remove image/caption cruft
        .replace(/<img[^>]+>/gi, "")
        .replace(/<figcaption[^>]*>[\s\S]*?<\/figcaption>/gi, "\n")
        // Remove HTML tags (block tags become line breaks), decode entities
        .replace(/\r\n?/g, "\n")
        .replace(BLOCK_TAG, "\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&nbsp;/g, " ")
        // Fixed boilerplate phrases (social share, reactions, comment jump, skip links, site names): cut out the phrase only
        .replace(/\bShare to (?:Twitter|LinkedIn|Facebook|X|Reddit|Mastodon)\b/gi, "")
        .replace(/\bAdd reaction\b|\bJump to Comments\b|\bCopy link\b|\bCopied to Clipboard\b/gi, "")
        .replace(/\bNavigation menu\b|\bSkip to content\b|\bPowered by Algolia\b|\bDEV Community\b/gi, "")
        // A short line (up to 80 more characters) that opens with a call to action or a "more from" teaser is that boilerplate line
        .replace(/^[ \t]*(?:Log in|Create account|Sign up|Subscribe|Post via|Report Abuse|More from)\b[^\n]{0,80}$/gim, "")
        // Lines made only of widget words ("Like", "Save", "Search", "Like · Comment · Share", "12 reactions")
        .replace(WIDGET_LINE, "")
        .replace(REACTION_RUN, "")
        // Remove repeated word artifacts from bad HTML stripping
        .replace(/\b(Search|Home|Log)\s+\1\b/gi, "$1")
        // Collapse multiple spaces and newlines, trim
        .replace(/\s+/g, " ").trim();
}
