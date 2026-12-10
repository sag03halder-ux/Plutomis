"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useCopilot } from "@/components/copilot/CopilotProvider";
import { useTheme } from "next-themes";
import {
  BookOpenIcon,
  BotIcon,
  ClockIcon,
  MegaphoneIcon,
  PinIcon,
  PinOffIcon,
  Building2Icon,
  CheckSquareIcon,
  FileTextIcon,
  FolderOpenIcon,
  HashIcon,
  KeyboardIcon,
  LockIcon,
  MailIcon,
  MessageSquareIcon,
  MicIcon,
  MoonIcon,
  PenSquareIcon,
  RadioIcon,
  SettingsIcon,
  TableIcon,
  UserPlusIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { commandPages, type SuiteFlags } from "@/components/nav-config";
import { useCareerSuite } from "@/hooks/useCareerSuite";
import { useFundingSuite } from "@/hooks/useFundingSuite";
import { useRecruitSuite } from "@/hooks/useRecruitSuite";
import { useRecruitAgency } from "@/hooks/useRecruitAgency";
import { useCurrentPage } from "@/components/ds/page-title";
import { usePins } from "@/hooks/usePins";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { parseRecents, recentsKey } from "@/lib/recents";
import { isMac } from "@/lib/shortcuts";
import { useWorkspaceSearch } from "@/components/command-menu/useWorkspaceSearch";
import { PEOPLE_GROUP, personNote } from "@/components/command-menu/search-groups";
import type { SearchGroup } from "@/lib/api/files-api";
import { useConversations, useMemberLookup } from "@/hooks/useComms";
import { conversationTitle } from "@/components/messages/messages-model";

/** Icon per kind of search result; anything else indexed later falls back to a document icon. */
const RESULT_ICON: Record<string, LucideIcon> = {
  lead: UserPlusIcon,
  campaign: MailIcon,
  lead_sheet: TableIcon,
  file: FolderOpenIcon,
  doc: BookOpenIcon,
  task: CheckSquareIcon,
  person: UserRoundIcon,
  company: Building2Icon,
  email_thread: MailIcon,
  meeting_note: MicIcon,
};

/** Page and action matching while typing: every word of the query must appear in the entry's text. */
const matches = (text: string, query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = text.toLowerCase();
  return words.every((w) => hay.includes(w));
};

interface PageEntry {
  title: string;
  url: string;
  icon: LucideIcon;
  group: string;
  keywords?: string;
  shortcut?: string;
}

// Pages that are not sidebar entries but exist and are worth jumping to. Trends is left out on purpose (owner decision).
const EXTRA_PAGES: PageEntry[] = [
  // The sidebar's Content link opens Posts, so Posts is already listed (as "Content"); its Settings tab is listed here.
  { title: "Content settings", url: "/content-automation", icon: SettingsIcon, group: "Content", keywords: "content setup keywords voice schedule posts linkedin" },
  { title: "Auto comments", url: "/feed-automation", icon: RadioIcon, group: "Content", keywords: "engagement feed automation comments", shortcut: "G E" },
  { title: "Members", url: "/members-settings", icon: UserRoundIcon, group: "Settings", keywords: "team invite roles" },
  { title: "Calendar settings", url: "/settings?tab=calendar", icon: SettingsIcon, group: "Settings", keywords: "google connect availability" },
  { title: "Branding and whitelabel", url: "/settings?tab=branding", icon: SettingsIcon, group: "Settings", keywords: "logo colors domain" },
];

/** Every page of the sidebar, and with the Funding suite on for the workspace the pages of both suites (the suite choice never hides a page). */
const pagesFor = (flags: Partial<SuiteFlags>): PageEntry[] => [...commandPages(flags), ...EXTRA_PAGES];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShowShortcuts: () => void;
}

export default function CommandMenu({ open, onOpenChange, onShowShortcuts }: Props) {
  const navigate = useNavigate();
  const { name: copilotName, openPanel } = useCopilot();
  const location = useLocation();
  const page = useCurrentPage();
  const { workspaceId } = useWorkspace();
  const { enabled: fundingEnabled } = useFundingSuite();
  const { enabled: careerEnabled } = useCareerSuite();
  const { enabled: recruitEnabled } = useRecruitSuite();
  const { agency: recruitAgency } = useRecruitAgency();
  const PAGES = useMemo(() => pagesFor({ funding: fundingEnabled, recruit: recruitEnabled, career: careerEnabled, agency: recruitAgency }), [fundingEnabled, recruitEnabled, careerEnabled, recruitAgency]);
  const { isPinned, pin, unpin } = usePins();
  const { theme, setTheme } = useTheme();
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);
  const live = useWorkspaceSearch(search, open);
  const here = location.pathname + location.search;
  // Read when the menu opens: the tracker writes a visit after a short stay, never while the menu is open.
  const recents = useMemo(() => {
    if (!open) return [];
    try {
      return parseRecents(localStorage.getItem(recentsKey(workspaceId))).filter((r) => r.url !== here).slice(0, 5);
    } catch {
      return [];
    }
  }, [open, workspaceId, here]);
  const conversations = useConversations().data?.conversations ?? [];
  const lookup = useMemberLookup();
  const typing = search.trim().length > 0;
  const show = (text: string) => !typing || matches(text, search);

  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  const mod = isMac() ? "\u2318" : "Ctrl ";
  const pinnable = !!page && location.pathname !== "/" && !location.pathname.startsWith("/dev/");
  const pinned = isPinned(here);
  const actions = [
    { value: "New campaign create outreach", icon: MegaphoneIcon, label: "New campaign", run: () => navigate("/?new=campaign") },
    { value: "New list lead sheet import leads", icon: TableIcon, label: "New list", run: () => navigate("/lists?new=true") },
    { value: "Write post new post compose create", icon: PenSquareIcon, label: "Write post", run: () => navigate("/posts?compose=1") },
    { value: "New task create todo follow-up", icon: CheckSquareIcon, label: "New task", run: () => navigate("/tasks?new=1") },
    { value: `Ask ${copilotName} copilot agent assistant chat`, icon: BotIcon, label: `Ask ${copilotName}`, run: () => openPanel(), hint: `${mod}J` },
    ...(pinnable
      ? [{ value: `${pinned ? "Unpin" : "Pin"} this page sidebar favourite`, icon: pinned ? PinOffIcon : PinIcon, label: pinned ? `Unpin ${page}` : `Pin ${page} to the sidebar`, run: () => (pinned ? unpin(here) : pin({ url: here, title: page! })) }]
      : []),
    { value: "Toggle theme dark light mode", icon: MoonIcon, label: "Toggle dark mode", run: () => setTheme(theme === "dark" ? "light" : "dark") },
    { value: "Keyboard shortcuts help", icon: KeyboardIcon, label: "Keyboard shortcuts", run: onShowShortcuts, hint: "?" },
  ].filter((a) => show(a.value));
  const channels = conversations
    .map((c) => ({ c, title: conversationTitle(c, lookup.members, lookup.myId) }))
    .filter(({ c, title }) => show(`${c.kind === "dm" ? "message dm" : "channel"} ${title}`));
  const pages = PAGES.filter((p) => show(`${p.title} ${p.group} ${p.keywords ?? ""}`));
  const showRecents = !typing && recents.length > 0;
  const anything = showRecents || actions.length > 0 || pages.length > 0 || channels.length > 0 || live.groups.some((g) => g.results.length > 0);

  // People come first when the query looks like a name, above the pages and actions that happen to match.
  const liveGroups = live.groups.filter((g) => g.results.length > 0);
  const peopleFirst = liveGroups[0]?.type === PEOPLE_GROUP ? liveGroups[0] : null;
  const liveRest = peopleFirst ? liveGroups.slice(1) : liveGroups;
  const renderGroup = (group: SearchGroup) => (
    <CommandGroup key={group.type} heading={group.label}>
      {group.results.map((r) => {
        const Icon = RESULT_ICON[r.type] ?? FileTextIcon;
        const note = personNote(r) ?? r.tags;
        return (
          <CommandItem key={`${r.type}-${r.id}`} value={`result ${r.type} ${r.id}`} onSelect={() => run(() => navigate(r.href))}>
            <Icon />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{r.title}</span>
              {r.snippet && <span className="truncate text-xs text-muted-foreground">{r.snippet}</span>}
            </span>
            {note && <CommandShortcut className="max-w-28 truncate">{note}</CommandShortcut>}
          </CommandItem>
        );
      })}
    </CommandGroup>
  );

  return (
    // The list is filtered here (pages and actions) and on the server (results), so cmdk's own filter is off.
    <CommandDialog open={open} onOpenChange={onOpenChange} shouldFilter={false}>
      <DialogTitle className="sr-only">Command menu</DialogTitle>
      <DialogDescription className="sr-only">Search for a page, an action, a person or lead by name, title, company or email, a campaign or a file.</DialogDescription>
      <CommandInput value={search} onValueChange={setSearch} placeholder="Search pages, people, campaigns and files..." />
      <CommandList className="max-h-[360px]">
        {!anything && !live.pending && <CommandEmpty>{live.failed ? "Search is not available right now." : "No results found."}</CommandEmpty>}

        {peopleFirst && renderGroup(peopleFirst)}
        {peopleFirst && (actions.length > 0 || channels.length > 0 || pages.length > 0) && <CommandSeparator />}

        {showRecents && (
          <>
            <CommandGroup heading="Recent">
              {recents.map((r) => (
                <CommandItem key={r.url} value={`recent ${r.url}`} onSelect={() => run(() => navigate(r.url))}>
                  <ClockIcon />
                  {r.title}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {actions.length > 0 && (
          <CommandGroup heading="Actions">
            {actions.map((a) => (
              <CommandItem key={a.label} value={a.value} onSelect={() => run(a.run)}>
                <a.icon />
                {a.label}
                {a.hint && <CommandShortcut>{a.hint}</CommandShortcut>}
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {channels.length > 0 && (
          <>
            {actions.length > 0 && <CommandSeparator />}
            <CommandGroup heading="Channels and messages">
              {channels.map(({ c, title }) => {
                const Icon = c.kind === "dm" ? MessageSquareIcon : c.visibility === "private" ? LockIcon : HashIcon;
                return (
                  <CommandItem key={c.id} value={`${c.kind === "dm" ? "message dm" : "channel"} ${title}`} onSelect={() => run(() => navigate(`/messages/${c.id}`))}>
                    <Icon />
                    {title}
                    {c.unread_count > 0 && <CommandShortcut>{c.unread_count} unread</CommandShortcut>}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </>
        )}

        {(actions.length > 0 || channels.length > 0) && pages.length > 0 && <CommandSeparator />}

        {pages.length > 0 && (
          <CommandGroup heading="Go to">
            {pages.map((page) => {
              const Icon = page.icon;
              return (
                <CommandItem key={page.url} value={`page ${page.title} ${page.group}`} onSelect={() => run(() => navigate(page.url))}>
                  <Icon />
                  {page.title}
                  <CommandShortcut>{page.shortcut ?? page.group}</CommandShortcut>
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}

        {liveRest.map(renderGroup)}

        {live.pending && live.groups.length === 0 && (
          <div role="status" className="px-4 py-3 text-sm text-muted-foreground">
            Searching...
          </div>
        )}
      </CommandList>
      <div className="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
        <span>Enter to open</span>
        <span>Esc to close</span>
      </div>
    </CommandDialog>
  );
}
