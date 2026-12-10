/**
 * Document titles. Every page has a title so browser tabs, history, bookmarks and screen readers can tell pages apart.
 * A page that renders a PageHeader names itself; every other route is named by `titleForPath` below.
 */

const FALLBACK_APP_NAME = "Plutomis";

/** "Campaigns · QA Workspace · Plutomis". Parts that are empty are left out. */
export function formatDocumentTitle(page: string | null | undefined, workspaceName?: string | null, appName?: string | null): string {
  const app = appName && appName.trim() && appName.trim() !== "Welcome to" ? appName.trim() : FALLBACK_APP_NAME;
  const parts = [page?.trim(), workspaceName?.trim(), app].filter((p): p is string => !!p);
  return parts.join(" · ");
}

/** Titles of routes that do not render a PageHeader (yet). Longest matching prefix wins; "/" matches only itself. */
const ROUTE_TITLES: [prefix: string, title: string][] = [
  ["/", "Today"],
  ["/accounts", "LinkedIn accounts"],
  ["/campaigns", "Campaigns"],
  ["/campaigndetails", "Campaign"],
  ["/funnels", "Funnels"],
  ["/funds", "VC funds"],
  ["/raise", "Raise"],
  ["/raise/profile", "Your round"],
  ["/raise/matches", "Matches"],
  ["/raise/pipeline", "Pipeline"],
  ["/lists", "Lists"],
  ["/leads", "Lists"],
  ["/lead-sheets", "List"],
  ["/inbox", "Inbox"],
  ["/templates", "Message library"],
  ["/post-templates", "Post templates"],
  ["/content-automation", "Content settings"],
  ["/copilot", "Xupy"],
  ["/trends", "Trends"],
  ["/trend-calendar", "Content calendar"],
  ["/posts", "Posts"],
  ["/feed-automation", "Auto comments"],
  ["/tasks", "Tasks"],
  ["/calendar", "Calendar"],
  ["/messages", "Messages"],
  ["/docs", "Docs"],
  ["/crm", "People"],
  ["/crm/companies", "Companies"],
  ["/crm/deals", "Deals"],
  ["/canvas", "Canvas"],
  ["/files", "Files"],
  ["/bot", "Bot"],
  ["/bot/review", "Review queue"],
  ["/memory", "Memory"],
  ["/meeting-notes", "Meeting notes"],
  ["/guides", "Guides"],
  ["/settings", "Settings"],
  ["/settings/crm", "CRM settings"],
  ["/members-settings", "Members"],
  ["/team-settings", "Members"],
];

const prefixMatch = (path: string, prefix: string) =>
  prefix === "/" ? path === "/" : path === prefix || path.startsWith(prefix + "/");

export function titleForPath(pathname: string): string | null {
  let best: string | null = null;
  let bestLen = -1;
  for (const [prefix, title] of ROUTE_TITLES) {
    if (prefixMatch(pathname, prefix) && prefix.length > bestLen) {
      best = title;
      bestLen = prefix.length;
    }
  }
  return best;
}
