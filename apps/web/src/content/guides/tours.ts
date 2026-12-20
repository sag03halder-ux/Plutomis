import type { TourId } from "./types";

/**
 * Guided tours ("Show me"): a few spotlight tooltips over the real screen. A step with no `target` (or whose target is not on the page)
 * shows as a centred card, so a tour never breaks when a screen changes. Targets are CSS selectors, usually `[data-tour="..."]`.
 */
export interface TourStep {
  title: string;
  body: string;
  target?: string;
}

export interface TourDef {
  id: TourId;
  /** The screen the tour runs on. */
  route: string;
  title: string;
  /** The guide that explains the same thing in full. */
  guide: string;
  steps: TourStep[];
}

export const TOURS: TourDef[] = [
  {
    id: "accounts",
    route: "/accounts",
    title: "LinkedIn accounts",
    guide: "connect-linkedin",
    steps: [
      { title: "Your sending accounts", body: "Every LinkedIn account you connect lives here. Campaigns send from these accounts, and only from them.", target: '[data-tour="accounts-list"]' },
      { title: "Connect an account", body: "Press Connect Account to sign in on a secure page. You come back here when it is done. Nothing connects until you press it.", target: '[data-tour="accounts-connect"]' },
      { title: "Limits keep it safe", body: "Open an account's settings to see its weekly limits for requests, messages and InMails. Lower is safer. A new account should start gently." },
      { title: "If an account needs you", body: "A status like Reconnect required means LinkedIn asked for a new sign in. Campaigns that send through it wait until you reconnect." },
    ],
  },
  {
    id: "campaigns",
    route: "/campaigns",
    title: "Campaigns",
    guide: "launch-first-campaign",
    steps: [
      { title: "All your campaigns", body: "Each row is a campaign: who it writes to, from which account, and how it is doing.", target: '[data-tour="campaigns-table"]' },
      { title: "Make a new one", body: "A new campaign starts as a draft. It sends nothing until you open it and press Start.", target: '[data-tour="campaigns-new"]' },
      { title: "Start and pause are yours", body: "Starting, pausing and resuming are always a click from you. Nothing and no one starts a campaign for you, including Pluto." },
    ],
  },
  {
    id: "lists",
    route: "/lists",
    title: "Lists",
    guide: "build-first-list",
    steps: [
      { title: "Your lists", body: "A list is a group of people to contact. The quality bar shows how many look like a strong fit.", target: '[data-tour="lists-table"]' },
      { title: "Make a list", body: "Choose where the people come from: a LinkedIn search, a CSV file, your connections and more.", target: '[data-tour="lists-new"]' },
      { title: "Check before you use it", body: "Open a list to see its people and its import history. A campaign reads from a list, so tidy the list first." },
    ],
  },
  {
    id: "inbox",
    route: "/inbox",
    title: "Inbox",
    guide: "handle-replies",
    steps: [
      { title: "One place for replies", body: "LinkedIn conversations and email threads land together. Needs reply shows the ones waiting for you.", target: '[data-tour="inbox-views"]' },
      { title: "Open a conversation", body: "Pick one to read the thread. The panel on the side shows who the person is.", target: '[data-tour="inbox-list"]' },
      { title: "Write, then send yourself", body: "Suggest drafts replies for you to edit. Nothing sends until you press Send, or Ctrl or Cmd with Enter inside the message box.", target: '[data-tour="inbox-composer"]' },
      { title: "Triage the quiet ones", body: "Snooze brings a conversation back later. Archive moves it to Done. Neither touches LinkedIn or your mailbox." },
    ],
  },
  {
    id: "copilot",
    route: "/copilot",
    title: "Pluto",
    guide: "meet-copilot",
    steps: [
      { title: "Ask in plain words", body: "Tell Pluto what you want. It looks at your workspace and answers, or prepares something for you to review.", target: '[data-tour="copilot-chat"]' },
      { title: "Plans wait for you", body: "When it prepares changes, they show up as a plan with what will happen. Nothing has run until you approve." },
      { title: "Briefing and approvals", body: "This button opens today's briefing, your setup score and anything waiting for approval.", target: '[data-tour="copilot-side"]' },
      { title: "What it never does", body: "It never sends, starts, pauses, deletes, connects accounts or changes a limit. Those stay yours." },
    ],
  },
];

export const tourById = (id: string): TourDef | undefined => TOURS.find((t) => t.id === id);
