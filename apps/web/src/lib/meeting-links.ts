/**
 * Which record ids a "meetings and notes" panel asks by. A booking can be tied to a lead only (no person yet),
 * and the server filters on exactly the column it is given, so asking by person_id alone misses those. When the
 * panel knows both, it asks by person AND by lead and merges the two lists.
 */
export type MeetingScope = { personId?: string | null; leadId?: string | null; dealId?: string | null };

/** The lead id to ask by in addition to the person id, or null when person alone (or nothing) is enough. */
export function leadFallbackId({ personId, leadId, dealId }: MeetingScope): string | null {
  return !dealId && personId && leadId ? leadId : null;
}

/** Concatenate lists, keeping the first row per id (the order of `lists` is the order of preference). */
export function mergeById<T extends { id: string }>(...lists: Array<ReadonlyArray<T> | undefined>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const list of lists) for (const row of list ?? []) if (!seen.has(row.id)) (seen.add(row.id), out.push(row));
  return out;
}
