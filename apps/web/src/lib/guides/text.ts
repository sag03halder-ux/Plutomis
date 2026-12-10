import type { Block, Guide } from "@/content/guides/types";
import { stripInline } from "./inline";

/** The readable text of one block (markup removed), with its parts joined by spaces. */
export function blockText(b: Block): string {
  switch (b.type) {
    case "heading": return b.text;
    case "paragraph": return stripInline(b.text);
    case "list": return b.items.map(stripInline).join(" ");
    case "steps": return b.items.map((s) => `${s.title}. ${stripInline(s.body)}`).join(" ");
    case "callout": return [b.title, stripInline(b.text)].filter(Boolean).join(". ");
    case "checklist": return [b.title, ...b.items].filter(Boolean).join(" ");
    case "tryIt": return [b.label, b.note].filter(Boolean).join(". ");
    case "diagram": return b.caption;
    case "faq": return b.items.map((f) => `${f.q} ${stripInline(f.a)}`).join(" ");
  }
}

export const guideText = (g: Guide): string => g.blocks.map(blockText).join(" ");

export const wordCount = (s: string): number => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** Reading time at about 200 words a minute, never under one minute. */
export const readingMinutes = (g: Guide): number => Math.max(1, Math.round(wordCount(`${g.title}. ${g.summary}. ${guideText(g)}`) / 200));

/** Every piece of text in a guide that a person reads, for the content checks (em dashes and the like). */
export function allStrings(g: Guide): string[] {
  const out: string[] = [g.title, g.summary];
  for (const b of g.blocks) {
    switch (b.type) {
      case "heading": out.push(b.text); break;
      case "paragraph": out.push(b.text); break;
      case "list": out.push(...b.items); break;
      case "steps": b.items.forEach((s) => out.push(s.title, s.body)); break;
      case "callout": out.push(b.text); if (b.title) out.push(b.title); break;
      case "checklist": out.push(...b.items); if (b.title) out.push(b.title); break;
      case "tryIt": out.push(b.label); if (b.note) out.push(b.note); break;
      case "diagram": out.push(b.caption); break;
      case "faq": b.items.forEach((f) => out.push(f.q, f.a)); break;
    }
  }
  return out;
}
