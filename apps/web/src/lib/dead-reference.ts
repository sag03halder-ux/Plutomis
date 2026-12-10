/**
 * Forms keep the ids of the things they point at (the lead sheet of a campaign, the owner of a deal). When that thing is
 * deleted or leaves the workspace, the stored id stays behind, and a form that sends it back on every save makes the
 * server answer 404 "... not found" forever. The page cannot fix that by itself, so it has to notice the id is dead,
 * stop sending it, and tell the person what is missing so they choose what happens.
 *
 * `isDeadReference` says an id is dead only when the list it should be in has really loaded: with the list still
 * loading, or the request failed, nothing is dead, so a slow network can never make a page drop a good id.
 */
export function isDeadReference(id: string | null | undefined, knownIds: Iterable<string>, listLoaded: boolean): boolean {
  if (!id || !listLoaded) return false;
  for (const known of knownIds) if (known === id) return false;
  return true;
}

/**
 * Which of a stored deal's references no longer resolve, and are still what the form holds (once the person picks
 * another one, or clears it, it is no longer a dead one). The person and the company come back from the server with a
 * name, so a stored id with no name is a record that is gone; the owner is dead when the member list has loaded and
 * does not hold them.
 */
export function deadDealRefs(
  deal: { person_id: string | null; person_name: string | null; company_id: string | null; company_name: string | null; owner_user_id: string | null } | null,
  current: { personId: string | null; companyId: string | null; ownerId: string | null },
  memberIds: Iterable<string>,
  membersLoaded: boolean,
): { person: boolean; company: boolean; owner: boolean } {
  if (!deal) return { person: false, company: false, owner: false };
  return {
    person: !!deal.person_id && deal.person_name === null && current.personId === deal.person_id,
    company: !!deal.company_id && deal.company_name === null && current.companyId === deal.company_id,
    owner: !!deal.owner_user_id && current.ownerId === deal.owner_user_id && isDeadReference(deal.owner_user_id, memberIds, membersLoaded),
  };
}
