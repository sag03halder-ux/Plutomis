/** Helpers over TipTap JSON that do not need the editor. */

import type { DocNode, DocRefInfo } from "@/lib/api/docs-api";

/** Where a mention chip goes. Server-resolved hrefs (see DocRefInfo) win; this covers chips inserted this session. */
export function entityHref(type: string, id: string): string | null {
  switch (type) {
    case "doc": return `/docs/${id}`;
    case "campaign": return `/campaigndetails?id=${id}`;
    case "lead_sheet": return `/lead-sheets/${id}`;
    default: return null;
  }
}

/**
 * Returns the content with every mention's label set to the current name and `unavailable` set when the target is
 * gone or not visible to this person. Renames never break a doc, and a dead chip is shown as such.
 */
export function applyRefInfo(content: DocNode, refs: DocRefInfo[]): DocNode {
  if (refs.length === 0) return content;
  const byKey = new Map(refs.map((r) => [`${r.type}/${r.id}`, r]));
  const walk = (node: DocNode): DocNode => {
    if (node.type === "mention") {
      const attrs = node.attrs ?? {};
      const info = byKey.get(`${attrs.entityType}/${attrs.entityId}`);
      if (!info) return node;
      return { ...node, attrs: { ...attrs, label: info.available && info.label ? info.label : attrs.label, unavailable: !info.available, href: info.href } };
    }
    return node.content ? { ...node, content: node.content.map(walk) } : node;
  };
  return walk(content);
}

export function firstMentionLabels(content: DocNode): number {
  let n = 0;
  const walk = (node: DocNode) => { if (node.type === "mention") n++; node.content?.forEach(walk); };
  walk(content);
  return n;
}

const plainText = (node: DocNode): string => (node.type === "text" ? node.text ?? "" : (node.content ?? []).map(plainText).join(""));
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * An imported document often opens with a level 1 heading that repeats the doc's title, so the page showed the title twice.
 * Drops that first heading when its text equals the title (ignoring case and spacing). Anything else is left alone, and a doc
 * that was only that heading keeps an empty paragraph so the editor still has somewhere to type.
 */
export function stripLeadingTitleHeading(content: DocNode, title: string): DocNode {
  const first = content.content?.[0];
  if (!first || first.type !== "heading" || first.attrs?.level !== 1) return content;
  const heading = norm(plainText(first));
  if (!heading || heading !== norm(title)) return content;
  const rest = content.content!.slice(1);
  return { ...content, content: rest.length ? rest : [{ type: "paragraph" }] };
}
