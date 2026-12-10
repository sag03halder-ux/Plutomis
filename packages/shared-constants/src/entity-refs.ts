/**
 * Reference grammar for objects mentioned inside stored text: a plain markdown link with a private scheme,
 *
 *     [Anna Schmidt](gp:person/6f1c...)
 *
 * One parser and serializer used by editors, the agent renderer, the search indexer and the server-side link
 * deriver, so they cannot drift apart. Pure functions, no dependencies.
 *
 * Rules:
 * - The label in storage is only a cache. Render by looking the object up; never trust the label.
 * - Only types in ENTITY_TYPES are references. `gp:unknown/1` is left alone as ordinary text.
 * - Ids use a restricted alphabet (see ENTITY_ID_PATTERN) so a crafted id cannot break out of the link.
 * - `\`, `[` and `]` in a label are backslash-escaped when serialized and unescaped when parsed.
 */

import { isEntityType, type EntityType } from "./entity-types.js";

export const ENTITY_ID_PATTERN = /^[A-Za-z0-9_.:~-]{1,128}$/;

export interface EntityRef {
  type: EntityType;
  id: string;
  label: string;
}

export interface ParsedEntityRef extends EntityRef {
  /** the exact source text of the reference */
  raw: string;
  /** start offset in the parsed text, inclusive */
  start: number;
  /** end offset in the parsed text, exclusive */
  end: number;
}

export function isValidEntityId(id: unknown): id is string {
  return typeof id === "string" && ENTITY_ID_PATTERN.test(id);
}

function escapeLabel(label: string): string {
  return label.replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, " ");
}

function unescapeLabel(label: string): string {
  return label.replace(/\\([\\[\]])/g, "$1");
}

/** `[Label](gp:type/id)`. Throws on a type or id that could not be parsed back. */
export function serializeRef(ref: EntityRef): string {
  if (!isEntityType(ref.type)) throw new Error(`Unknown entity type: ${String(ref.type)}`);
  if (!isValidEntityId(ref.id)) throw new Error(`Invalid entity id: ${String(ref.id)}`);
  return `[${escapeLabel(String(ref.label ?? ""))}](gp:${ref.type}/${ref.id})`;
}

// label: any run of non-bracket characters or escaped characters; id: restricted alphabet, validated again below
const REF_PATTERN = /\[((?:\\.|[^\\[\]])*)\]\(gp:([a-z_]+)\/([^)\s]*)\)/g;

/** Every valid reference in the text, in order. Duplicates are kept; see uniqueRefs. */
export function parseRefs(text: string): ParsedEntityRef[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const out: ParsedEntityRef[] = [];
  for (const match of text.matchAll(REF_PATTERN)) {
    const [raw, label, type, id] = match;
    if (!isEntityType(type) || !isValidEntityId(id)) continue;
    const start = match.index ?? 0;
    out.push({ type, id, label: unescapeLabel(label), raw, start, end: start + raw.length });
  }
  return out;
}

/** References deduplicated by type and id (first label wins), in order of first appearance. */
export function uniqueRefs(text: string): EntityRef[] {
  const seen = new Set<string>();
  const out: EntityRef[] = [];
  for (const ref of parseRefs(text)) {
    const key = `${ref.type}/${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: ref.type, id: ref.id, label: ref.label });
  }
  return out;
}

/** Text with every reference replaced by whatever `render` returns (for example a chip, or the plain label). */
export function replaceRefs(text: string, render: (ref: ParsedEntityRef) => string): string {
  const refs = parseRefs(text);
  if (refs.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const ref of refs) {
    out += text.slice(cursor, ref.start) + render(ref);
    cursor = ref.end;
  }
  return out + text.slice(cursor);
}
