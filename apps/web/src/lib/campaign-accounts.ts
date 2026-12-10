/**
 * A campaign stores the ids of the LinkedIn accounts it sends from. When an account is removed and connected again it
 * gets a NEW id, and the campaign keeps pointing at the old one. The page hides ids it cannot find an account for, so
 * nobody could see or remove it, and every save sent it back: the server refuses an account that is not in the
 * workspace (404), so the campaign could not be saved at all.
 *
 * `keepKnownAccountIds` drops the ids with no account in the workspace. It only does so once the account list has
 * really loaded: with the list still empty (loading, or the request failed) it leaves the ids alone, so a slow
 * network can never wipe a campaign's sender.
 */
export function keepKnownAccountIds(selected: string[], knownAccountIds: string[], accountsLoaded: boolean): string[] {
  if (!accountsLoaded) return selected;
  const known = new Set(knownAccountIds);
  return selected.filter((id) => known.has(id));
}
