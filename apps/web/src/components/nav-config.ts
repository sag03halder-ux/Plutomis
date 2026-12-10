/**
 * The sidebar model: groups of links. The command menu reads the same list, so a page added here shows up in both.
 *
 * Rules (redesign R2): about 14 links are visible, in four groups; everything else is a tab inside a page, a Settings
 * page, or a command menu entry. Do not add a group without removing one. Members and Billing live under Settings, and
 * Xupy is the "Ask <name>" button in the header and a full page at /copilot. Old URLs keep working (see the redirects in App.tsx).
 * Trends is deliberately not an entry (owner decision); it is reached through the Content tabs.
 *
 * Two suites (Funding suite, lane A): NAV_SECTIONS is the Outreach suite and stays exactly as above. When the Funding suite is on for a workspace
 * (FUNDING_SUITE, see hooks/useFundingSuite.ts) a switcher offers a second sidebar, FUNDING_SECTIONS. The group rule holds in each suite: four groups
 * counting the unlabelled top one, so Funding has Raise and Discover (its own) and the shared Workspace group, which carries People and Campaigns first.
 * The VC fund directory (/funds) is part of the Funding suite: it is listed only in Funding > Discover > Investors, so a workspace without the suite
 * never sees it (suite access: an env flag, an admin grant or a plan).
 * The command menu lists the pages of both suites (commandSections).
 */

import {
  BookOpenIcon,
  BriefcaseIcon,
  BrainIcon,
  CalendarDaysIcon,
  CheckSquareIcon,
  ContactRoundIcon,
  CompassIcon,
  FileTextIcon,
  FilterIcon,
  LandmarkIcon,
  KanbanIcon,
  FolderOpenIcon,
  HandCoinsIcon,
  InboxIcon,
  LayoutDashboardIcon,
  LifeBuoyIcon,
  ListChecksIcon,
  MailIcon,
  MessagesSquareIcon,
  MicIcon,
  SettingsIcon,
  ShapesIcon,
  SparklesIcon,
  TargetIcon,
  UserRoundIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { CONTENT_AUTOMATION_PREFIXES, CONTENT_HOME } from "@/components/content-automation/tabs";
// Plutomis Recruit (RECRUITER_SUITE) icon, kept apart from the list above so the suites do not edit the same lines
import { BriefcaseBusinessIcon } from "lucide-react";
// Recruit's agency mode: its own icons too (ContactRoundIcon and HandCoinsIcon come from the list above)
import { Building2Icon, RadarIcon } from "lucide-react";

export interface NavItem {
  title: string;
  url: string;
  icon: LucideIcon;
  /** Extra path prefixes that keep this item highlighted. */
  match?: string[];
  /** Shows a count badge next to the title. */
  badge?: "messages" | "bot-review";
  /** Words the command menu also matches ("crm" finds People). */
  keywords?: string;
  /** The "g then letter" shortcut, shown in the command menu. */
  shortcut?: string;
}

export interface NavSection {
  /** Group name. Empty for the unlabelled top group. */
  label: string;
  items: NavItem[];
  /** The user can fold this group. Items stay reachable from the command menu either way. */
  collapsible?: boolean;
  /** Open until the user folds it. A group that holds the current page is always open. */
  defaultOpen?: boolean;
}

export const NAV_SECTIONS: NavSection[] = [
  {
    label: "",
    items: [
      { title: "Today", url: "/", icon: LayoutDashboardIcon, keywords: "dashboard home overview", shortcut: "G D" },
      { title: "Inbox", url: "/inbox", icon: InboxIcon, keywords: "replies conversations linkedin", shortcut: "G I" },
      { title: "Tasks", url: "/tasks", icon: CheckSquareIcon, keywords: "todo", shortcut: "G T" },
    ],
  },
  {
    label: "Outreach",
    items: [
      { title: "Campaigns", url: "/campaigns", icon: MailIcon, match: ["/campaigndetails"], keywords: "sequences outreach", shortcut: "G C" },
      { title: "People", url: "/crm", icon: ContactRoundIcon, match: ["/lead-tracker"], keywords: "crm contacts leads tracker companies deals", shortcut: "G R" },
      { title: "Lists", url: "/lists", icon: ListChecksIcon, match: ["/leads", "/lead-sheets"], keywords: "lead sheets leads import", shortcut: "G L" },
      { title: "Message library", url: "/templates", icon: FileTextIcon, keywords: "templates messages snippets" },
      { title: "Funnels", url: "/funnels", icon: FilterIcon, keywords: "conversion stages" },
      { title: "LinkedIn accounts", url: "/accounts", icon: UsersIcon, keywords: "connect seats", shortcut: "G A" },
    ],
  },
  {
    // One suite for trends, posts and engagement. See components/content-automation/tabs.ts.
    label: "Automation",
    items: [
      { title: "Content", url: CONTENT_HOME, icon: SparklesIcon, match: CONTENT_AUTOMATION_PREFIXES, keywords: "posts trends calendar auto comments engagement feed automation settings agent", shortcut: "G P" },
    ],
  },
  {
    label: "Workspace",
    collapsible: true,
    defaultOpen: false,
    items: [
      { title: "Calendar", url: "/calendar", icon: CalendarDaysIcon, keywords: "meetings bookings", shortcut: "G K" },
      { title: "Messages", url: "/messages", icon: MessagesSquareIcon, badge: "messages", keywords: "chat team channels", shortcut: "G M" },
      { title: "Meeting notes", url: "/meeting-notes", icon: MicIcon, keywords: "calls recordings transcripts summaries notes", shortcut: "G N" },
      { title: "Docs", url: "/docs", icon: BookOpenIcon, shortcut: "G O" },
      { title: "Memory", url: "/memory", icon: BrainIcon, keywords: "team memory agent remember facts" },
      { title: "Files", url: "/files", icon: FolderOpenIcon, shortcut: "G F" },
      { title: "Canvas", url: "/canvas", icon: ShapesIcon, keywords: "board whiteboard", shortcut: "G V" },
    ],
  },
];

/** Account chrome, pinned to the bottom of the sidebar. Members and Billing are tabs of Settings, so Settings stays lit for them. */
export const NAV_FOOTER: NavItem[] = [
  {
    title: "Settings",
    url: "/settings",
    icon: SettingsIcon,
    match: ["/members-settings", "/team-settings"],
    keywords: "profile members calendar account crm",
    shortcut: "G S",
  },
];

/** Help, pinned above Settings in the sidebar footer. Guides is one link, not a group: the fixed set of groups above does not change. */
export const NAV_HELP: NavItem[] = [
  { title: "Guides", url: "/guides", icon: LifeBuoyIcon, keywords: "help tutorial learn getting started how to guide docs support", shortcut: "G H" },
];

/** Every navigable item, footer included. */
export const NAV_ALL: NavSection[] = [...NAV_SECTIONS, { label: "Help", items: NAV_HELP }, { label: "Account", items: NAV_FOOTER }];

const prefixMatch = (path: string, prefix: string) =>
  prefix === "/" ? path === "/" : path === prefix || path.startsWith(prefix + "/");

/**
 * The one item that owns a path: the item with the longest matching prefix, so
 * a longer prefix wins over a shorter one.
 */
export function activeNavUrl(path: string, sections: NavSection[] = NAV_ALL): string | null {
  let best: string | null = null;
  let bestLen = -1;
  for (const section of sections) {
    for (const item of section.items) {
      for (const prefix of [item.url, ...(item.match ?? [])]) {
        if (prefixMatch(path, prefix) && prefix.length > bestLen) {
          best = item.url;
          bestLen = prefix.length;
        }
      }
    }
  }
  return best;
}

// ---- the Funding suite -------------------------------------------------------------------------------------------------------------------

export type SuiteId = "outreach" | "funding" | "recruit" | "career";

/**
 * Which optional suites a workspace has. Outreach is always there. Missing keys mean off. `agency` is not a suite: it is Recruit's agency mode (a per-workspace
 * setting inside Recruit, only asked with Recruit on) and changes Recruit's sidebar and command menu pages.
 */
export interface SuiteFlags {
  funding: boolean;
  recruit: boolean;
  career: boolean;
  agency?: boolean;
}

const sectionNamed = (label: string): NavSection => NAV_SECTIONS.find((s) => s.label === label)!;
const itemNamed = (title: string): NavItem => NAV_SECTIONS.flatMap((s) => s.items).find((i) => i.title === title)!;

/** The VC funds entry as the Outreach suite has it today. With the Funding suite on it is shown as Investors, under Discover. */
export const FUNDS_URL = "/funds";

export const FUNDING_SECTIONS: NavSection[] = [
  sectionNamed(""),
  {
    label: "Raise",
    items: [
      { title: "Raise home", url: "/raise", icon: HandCoinsIcon, keywords: "fundraising round checklist investors raise money overview" },
      { title: "Your round", url: "/raise/profile", icon: UserRoundIcon, keywords: "raise profile round size sectors geography deck use of funds traction" },
      { title: "Matches", url: "/raise/matches", icon: TargetIcon, keywords: "investors ranked score fit reasons raise" },
      { title: "Pipeline", url: "/raise/pipeline", icon: KanbanIcon, keywords: "investor targets board stages funnel raise" },
    ],
  },
  {
    label: "Discover",
    items: [
      { title: "Investors", url: FUNDS_URL, icon: LandmarkIcon, keywords: "vc funds venture capital angels accelerators investors directory partners" },
      itemNamed("Lists"),
    ],
  },
  {
    // The shared Workspace group, with the two outreach tools a founder uses most in front. Folded by default, like in Outreach.
    ...sectionNamed("Workspace"),
    items: [itemNamed("People"), itemNamed("Campaigns"), ...sectionNamed("Workspace").items],
  },
];

/** Outreach with the Funding suite on: the same sidebar (the fund directory is a Funding page only, it is never in Outreach). */
const OUTREACH_WITH_FUNDING: NavSection[] = NAV_SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => i.url !== FUNDS_URL) }));

/** The sidebar sections of a suite. With the Funding suite off there is one suite, and it is NAV_SECTIONS as it always was. */
export function sectionsForSuite(suite: SuiteId, flags: Partial<SuiteFlags> = {}): NavSection[] {
  if (suite === "recruit" && flags.recruit) return flags.agency ? RECRUIT_AGENCY_SECTIONS : RECRUIT_SECTIONS;
  if (suite === "career" && flags.career) return CAREER_SECTIONS;
  if (!flags.funding) return NAV_SECTIONS;
  return suite === "funding" ? FUNDING_SECTIONS : OUTREACH_WITH_FUNDING;
}

const urlsOf = (sections: NavSection[]) => new Set(sections.flatMap((s) => s.items.map((i) => i.url)));
const OUTREACH_URLS = urlsOf(OUTREACH_WITH_FUNDING);
const FUNDING_URLS = urlsOf(FUNDING_SECTIONS);

/** Which suite lists this page (a page can be in both: Today, Inbox, Lists, People...). */
export function suitesForUrl(url: string): SuiteId[] {
  return [...(OUTREACH_URLS.has(url) ? (["outreach"] as const) : []), ...(FUNDING_URLS.has(url) ? (["funding"] as const) : [])];
}

/**
 * The suite whose sidebar this path belongs to, or null when both list it (the remembered suite decides) or neither does (a page such as /posts: the
 * remembered suite stays). The Funding suite owns /raise and /funds with it on; Outreach owns the pages only it lists.
 */
export function suiteOwningPath(path: string): SuiteId | null {
  const funding = activeNavUrl(path, FUNDING_SECTIONS);
  const outreach = activeNavUrl(path, OUTREACH_WITH_FUNDING);
  if (funding && !outreach) return "funding";
  if (outreach && !funding) return "outreach";
  return null;
}

export interface CommandPage {
  title: string;
  url: string;
  icon: LucideIcon;
  group: string;
  keywords?: string;
  shortcut?: string;
}

/**
 * Every page the command menu lists, from both suites when the Funding suite is on (nothing is hidden by the suite choice), from NAV_ALL alone when it is off.
 * A page two suites share appears once. The group says where it lives: "Outreach", "Funding · Raise", "Funding · Discover".
 */
export function commandPages(flags: Partial<SuiteFlags> = {}): CommandPage[] {
  const toPage = (item: NavItem, group: string): CommandPage => ({ title: item.title, url: item.url, icon: item.icon, group, keywords: item.keywords, shortcut: item.shortcut });
  // the own pages of the Recruit and Career suites, when they are on (their shared groups are already listed by the other suites), in the switcher's order
  const ownPages = [
    ...(flags.recruit ? (flags.agency ? RECRUIT_AGENCY_ITEMS : RECRUIT_OWN_ITEMS).map((i) => toPage(i, "Recruit")) : []),
    ...(flags.career ? careerCommandPages() : []),
  ];
  if (!flags.funding) return [...NAV_ALL.flatMap((s) => s.items.map((i) => toPage(i, s.label || "Main"))), ...ownPages];
  const seen = new Set<string>();
  const out: CommandPage[] = [];
  const push = (items: NavItem[], group: string) => {
    for (const item of items) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      out.push(toPage(item, group));
    }
  };
  for (const s of OUTREACH_WITH_FUNDING) push(s.items, s.label || "Main");
  for (const s of FUNDING_SECTIONS) push(s.items, s.label === "Raise" || s.label === "Discover" ? `Funding · ${s.label}` : s.label || "Main");
  push(NAV_HELP, "Help");
  push(NAV_FOOTER, "Account");
  return [...out, ...ownPages];
}

// ---- the Recruit suite (RECRUITER_SUITE, off by default) ------------------------------------------------------------------------------------

/** The pages only Recruit lists. Everything else in its sidebar is shared with Outreach, so those pages keep the suite the person chose last. */
export const RECRUIT_OWN_ITEMS: NavItem[] = [
  { title: "Jobs", url: "/recruit", icon: BriefcaseBusinessIcon, match: ["/recruit/jobs"], keywords: "recruiting hiring jobs openings roles requisitions candidates pipeline talent sourcing interviews" },
];

/** Recruit's sidebar: the shared top group, Recruit (its own), Reach (the outreach tools it sends with) and the shared Workspace group. Four groups, as the rule says. */
export const RECRUIT_SECTIONS: NavSection[] = [
  sectionNamed(""),
  { label: "Recruit", items: RECRUIT_OWN_ITEMS },
  { label: "Reach", items: [itemNamed("Campaigns"), itemNamed("Message library"), itemNamed("LinkedIn accounts")] },
  { ...sectionNamed("Workspace"), items: [itemNamed("People"), itemNamed("Lists"), ...sectionNamed("Workspace").items] },
];

/** Recruit in agency mode (a per-workspace setting): Jobs, then the agency's own pages. With agency mode off the sidebar is RECRUIT_SECTIONS, unchanged. */
export const RECRUIT_AGENCY_ITEMS: NavItem[] = [
  ...RECRUIT_OWN_ITEMS,
  { title: "Clients", url: "/recruit/clients", icon: Building2Icon, keywords: "agency clients companies accounts fee terms guarantee hiring managers" },
  { title: "Talent pool", url: "/recruit/pool", icon: ContactRoundIcon, keywords: "agency talent pool candidates database people owners" },
  { title: "Placements", url: "/recruit/placements", icon: HandCoinsIcon, keywords: "agency placements fees revenue invoices guarantee" },
  { title: "Find clients", url: "/recruit/find-clients", icon: RadarIcon, keywords: "agency business development hiring companies prospects job postings" },
];
export const RECRUIT_AGENCY_SECTIONS: NavSection[] = RECRUIT_SECTIONS.map((s) => (s.label === "Recruit" ? { ...s, items: RECRUIT_AGENCY_ITEMS } : s));

// ---- the Career suite (CAREERS_SUITE, see hooks/useCareerSuite.ts) ------------------------------------------------------------------------

/**
 * Plutomis Career: the job seeker's sidebar. Three groups: the shared top group, Career (its own pages) and the shared Workspace group with the two
 * outreach tools a job seeker uses for referrals (Campaigns, Lists) in front. With the suite off for a workspace none of this is ever drawn.
 */
export const CAREER_SECTIONS: NavSection[] = [
  sectionNamed(""),
  {
    label: "Career",
    items: [
      { title: "Career home", url: "/career", icon: BriefcaseIcon, keywords: "career jobs job search applications overview reminders" },
      { title: "Find jobs", url: "/career/jobs", icon: CompassIcon, keywords: "linkedin jobs search alerts saved searches openings" },
      { title: "Tracker", url: "/career/tracker", icon: KanbanIcon, match: ["/career/applications"], keywords: "applications board stages interviews offers job tracker" },
      { title: "Career profile", url: "/career/profile", icon: UserRoundIcon, keywords: "resume cv linkedin profile headline about target roles" },
    ],
  },
  {
    ...sectionNamed("Workspace"),
    items: [itemNamed("Campaigns"), itemNamed("Lists"), ...sectionNamed("Workspace").items],
  },
];

/** The Career pages for the command menu ("Career" group), added only when the suite is on. */
export function careerCommandPages(): CommandPage[] {
  return CAREER_SECTIONS[1].items.map((i) => ({ title: i.title, url: i.url, icon: i.icon, group: "Career", keywords: i.keywords, shortcut: i.shortcut }));
}
