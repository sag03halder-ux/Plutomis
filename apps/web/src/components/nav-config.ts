/**
 * The sidebar model: groups of links. The command menu reads the same list, so a page added here shows up in both.
 *
 * Rules (redesign R2): about 14 links are visible, in four groups; everything else is a tab inside a page, a Settings
 * page, or a command menu entry. Do not add a group without removing one. Members lives under Settings, and
 * Pluto is the "Ask <name>" button in the header and a full page at /copilot. Old URLs keep working (see the redirects in App.tsx).
 * Trends is deliberately not an entry (owner decision); it is reached through the Content tabs.
 */

import {
  BookOpenIcon,
  BrainIcon,
  CalendarDaysIcon,
  CheckSquareIcon,
  ContactRoundIcon,
  FileTextIcon,
  FilterIcon,
  FolderOpenIcon,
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
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { CONTENT_AUTOMATION_PREFIXES, CONTENT_HOME } from "@/components/content-automation/tabs";

export interface NavItem {
  title: string;
  url: string;
  icon: LucideIcon;
  /** Extra path prefixes that keep this item highlighted. */
  match?: string[];
  /** Shows a count badge next to the title. */
  badge?: "messages";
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

/** Account chrome, pinned to the bottom of the sidebar. Members is a tab of Settings, so Settings stays lit for them. */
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

export interface CommandPage {
  title: string;
  url: string;
  icon: LucideIcon;
  group: string;
  keywords?: string;
  shortcut?: string;
}

/** Every page the command menu lists: all of NAV_ALL, each under the name of its sidebar group. */
export function commandPages(): CommandPage[] {
  return NAV_ALL.flatMap((s) => s.items.map((item) => ({ title: item.title, url: item.url, icon: item.icon, group: s.label || "Main", keywords: item.keywords, shortcut: item.shortcut })));
}
