/** Pure helpers of the shared keyword card (no React, no network). */

/** Same keywords in the same order (case-insensitive: the server treats "AI SDR" and "ai sdr" as one). */
export function sameKeywordList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((k, i) => k.toLowerCase() === b[i].toLowerCase());
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Used by Engagement (2 accounts, 1 on) and Trends (1 monitor, off), and by your posts and Pluto." */
export function usedByLine(u: { trends: { monitors: number; running: number }; engagement: { accounts: number; running: number } }): string {
  const parts: string[] = [];
  if (u.engagement.accounts > 0) parts.push(`Engagement (${plural(u.engagement.accounts, "account", "accounts")}, ${u.engagement.running} on)`);
  if (u.trends.monitors > 0) parts.push(`Trends (${plural(u.trends.monitors, "monitor", "monitors")}, ${u.trends.running} on)`);
  return parts.length > 0 ? `Used by ${parts.join(" and ")}, your posts and Pluto` : "Used by your posts and Pluto, and by Engagement and Trends once you set them up";
}
