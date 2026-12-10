/**
 * The three bits of inline markup guide text may use: **bold**, `code` and [label](/route). Anything else is plain text, so a stray
 * asterisk never breaks a sentence. Links are internal only (a path that starts with one slash).
 */
export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; to: string };

const RE = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((\/(?!\/)[^)\s]*)\)/g;

export function parseInline(input: string): InlineToken[] {
  const out: InlineToken[] = [];
  let at = 0;
  for (const m of input.matchAll(RE)) {
    const idx = m.index ?? 0;
    if (idx > at) out.push({ kind: "text", text: input.slice(at, idx) });
    if (m[1] !== undefined) out.push({ kind: "bold", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "code", text: m[2] });
    else out.push({ kind: "link", text: m[3]!, to: m[4]! });
    at = idx + m[0].length;
  }
  if (at < input.length) out.push({ kind: "text", text: input.slice(at) });
  return out;
}

/** The text with the markup removed, for search and word counts. */
export const stripInline = (input: string): string => parseInline(input).map((t) => t.text).join("");

/** Every internal link inside a piece of text. */
export const inlineLinks = (input: string): string[] => parseInline(input).flatMap((t) => (t.kind === "link" ? [t.to] : []));
