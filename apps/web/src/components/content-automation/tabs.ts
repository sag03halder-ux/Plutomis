/**
 * The Content suite: Posts first (where people write and review), then the Calendar, Trends, Auto comments and Settings last. Pluto (header
 * button, /copilot) can drive all of it. Each tab is its own route; `match` lists every path prefix that should keep the tab (and the sidebar
 * entry) highlighted, so detail pages stay inside their tab. Routes did not change: Settings is still /content-automation and Auto comments is
 * still /feed-automation, so old links keep working.
 */

export interface ContentAutomationTab {
  label: string;
  to: string;
  match: string[];
}

export const CONTENT_AUTOMATION_TABS: ContentAutomationTab[] = [
  { label: "Posts", to: "/posts", match: ["/posts"] },
  { label: "Calendar", to: "/trend-calendar", match: ["/trend-calendar"] },
  { label: "Trends", to: "/trends", match: ["/trends"] },
  { label: "Auto comments", to: "/feed-automation", match: ["/feed-automation"] },
  { label: "Settings", to: "/content-automation", match: ["/content-automation"] },
];

/** Where the sidebar's Content link goes: the first tab, Posts. */
export const CONTENT_HOME = CONTENT_AUTOMATION_TABS[0].to;

/** Every path that belongs to the suite; drives the sidebar highlight. */
export const CONTENT_AUTOMATION_PREFIXES = [
  ...CONTENT_AUTOMATION_TABS.flatMap((t) => t.match),
  // Post templates has no tab (it is linked from the Posts page) but it is still part of Content.
  "/post-templates",
];

export const matchesPrefix = (path: string, prefixes: string[]) =>
  prefixes.some((p) => path === p || path.startsWith(p + "/"));

/**
 * The one tab that owns a path: the tab with the LONGEST matching prefix, so
 * a longer path wins over a shorter one.
 */
export function activeTab(path: string): ContentAutomationTab | null {
  let best: ContentAutomationTab | null = null;
  let bestLen = -1;
  for (const tab of CONTENT_AUTOMATION_TABS) {
    for (const p of tab.match) {
      if ((path === p || path.startsWith(p + "/")) && p.length > bestLen) {
        best = tab;
        bestLen = p.length;
      }
    }
  }
  return best;
}
