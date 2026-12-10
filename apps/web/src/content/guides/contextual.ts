/**
 * The "Guide" link in a page header points at one guide. Routes are matched by prefix, longest first. The pages that show the link
 * pass the slug directly (<GuideLink slug="..." />); this table is the single list the test checks and the command menu can reuse.
 */
export const CONTEXTUAL_GUIDES: { route: string; slug: string }[] = [
  { route: "/accounts", slug: "connect-linkedin" },
  { route: "/campaigns", slug: "launch-first-campaign" },
  { route: "/lists", slug: "build-first-list" },
  { route: "/inbox", slug: "handle-replies" },
  { route: "/copilot", slug: "meet-copilot" },
  { route: "/calendar", slug: "meetings-and-booking" },
  { route: "/settings", slug: "teach-it-about-your-company" },
];

/** Settings has one tab per topic, so its Guide link follows the open tab. */
export const SETTINGS_TAB_GUIDES: Record<string, string> = {
  profile: "welcome",
  "business-profile": "teach-it-about-your-company",
  playbooks: "teach-it-about-your-company",
  copilot: "meet-copilot",
  calendar: "meetings-and-booking",
  "meeting-notes": "meetings-and-booking",
  branding: "your-team",
  account: "your-team",
};
