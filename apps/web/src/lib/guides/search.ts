import type { Guide } from "@/content/guides/types";
import { blockText } from "./text";
import { stripInline } from "./inline";

export interface SearchHit {
  guide: Guide;
  score: number;
  /** A short passage that matched, or null when only the title or summary did. */
  snippet: string | null;
  /** The section (heading) the passage is under. */
  section: string | null;
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

export const tokenize = (q: string): string[] => norm(q).split(/[^a-z0-9]+/).filter((t) => t.length > 0);

/** Does a word of the text start with the term ("camp" finds "campaign")? */
const hasTerm = (hay: string, term: string) => new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(hay);

/**
 * Client side search over everything a guide says. Every word of the query must appear (as the start of a word) somewhere in the guide. The
 * title counts most, then the summary, then headings, then the body. Results are ordered by score, then by reading order.
 */
export function searchGuides(guides: Guide[], query: string): SearchHit[] {
  const terms = tokenize(query);
  if (terms.length === 0) return [];
  const hits: SearchHit[] = [];
  guides.forEach((guide, order) => {
    const title = norm(guide.title);
    const summary = norm(guide.summary);
    let section: string | null = null;
    const passages: { text: string; section: string | null; heading: boolean }[] = [];
    for (const b of guide.blocks) {
      if (b.type === "heading") { section = b.text; passages.push({ text: b.text, section, heading: true }); continue; }
      const text = blockText(b);
      if (text) passages.push({ text, section, heading: false });
    }
    const whole = [title, summary, ...passages.map((p) => norm(p.text))].join(" \n ");
    if (!terms.every((t) => hasTerm(whole, t))) return;
    let score = 0;
    for (const t of terms) {
      if (hasTerm(title, t)) score += 10;
      if (hasTerm(summary, t)) score += 5;
      if (passages.some((p) => p.heading && hasTerm(norm(p.text), t))) score += 4;
      score += Math.min(3, passages.filter((p) => !p.heading && hasTerm(norm(p.text), t)).length);
    }
    const best = passages.find((p) => !p.heading && terms.every((t) => hasTerm(norm(p.text), t))) ?? passages.find((p) => !p.heading && terms.some((t) => hasTerm(norm(p.text), t)));
    // only a heading matched: show it, so the result still says where the words are
    const head = best ? null : passages.find((p) => p.heading && terms.some((t) => hasTerm(norm(p.text), t)));
    hits.push({ guide, score: score * 1000 - order, snippet: best ? excerpt(best.text, terms) : head ? head.text : null, section: best?.section ?? null });
  });
  return hits.sort((a, b) => b.score - a.score).map((h) => ({ ...h, score: Math.round(h.score / 1000) }));
}

/** About 140 characters around the first matching word. */
export function excerpt(text: string, terms: string[], width = 140): string {
  const plain = stripInline(text).replace(/\s+/g, " ").trim();
  const low = norm(plain);
  let at = -1;
  for (const t of terms) {
    const m = new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(low);
    if (m) { at = m.index + m[1]!.length; break; }
  }
  if (at < 0) return plain.slice(0, width);
  let start = Math.max(0, at - Math.floor(width / 3));
  let end = Math.min(plain.length, start + width);
  // do not cut a word in half at either end
  if (start > 0) { const sp = plain.indexOf(" ", start); if (sp !== -1 && sp < at) start = sp + 1; }
  if (end < plain.length) { const sp = plain.lastIndexOf(" ", end); if (sp > at) end = sp; }
  return `${start > 0 ? "..." : ""}${plain.slice(start, end).trim()}${end < plain.length ? "..." : ""}`;
}
