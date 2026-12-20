/**
 * The shape of a guide. Guides are plain typed data (no React in here), so the hub, the search, the guided tours, the
 * contextual "Guide" links and, later, the mobile app can all read one source. Text may use three bits of inline markup:
 * `**bold**`, `code` and `[label](/route)` (an internal link; the content test checks that the route exists).
 * No em dashes anywhere (a test enforces it).
 */

export type GuideTopic = "basics" | "outreach" | "inbox" | "copilot" | "team";

export const TOPICS: { id: GuideTopic; label: string; blurb: string }[] = [
  { id: "basics", label: "Basics", blurb: "What Plutomis does and how to start safely." },
  { id: "outreach", label: "Outreach", blurb: "Find people, write to them, run a campaign." },
  { id: "inbox", label: "Inbox and meetings", blurb: "Handle replies and book the call." },
  { id: "copilot", label: "Pluto and AI", blurb: "An assistant that prepares things for you to approve." },
  { id: "team", label: "Team and account", blurb: "Keep accounts healthy and invite your team." },
];

/** The lucide icon a guide uses; the card and the page resolve the name in components/guides/icons.ts. */
export type GuideIconName =
  | "sparkles"
  | "linkedin"
  | "mail"
  | "list"
  | "pen"
  | "rocket"
  | "inbox"
  | "calendar"
  | "bot"
  | "brain"
  | "shield"
  | "users"
  | "wrench";

export type CalloutTone = "tip" | "careful" | "why";

/** Every diagram a guide may show. Each id must be registered in components/guides/diagrams.tsx (a test checks both ways). */
export const DIAGRAM_IDS = [
  "big-picture",
  "connect-flow",
  "weekly-limits",
  "list-sources",
  "message-editor",
  "sequence-timeline",
  "campaign-tabs",
  "start-checklist",
  "inbox-views",
  "booking-flow",
  "copilot-plan",
  "brain-map",
  "working-hours",
  "team-roles",
] as const;
export type DiagramId = (typeof DIAGRAM_IDS)[number];

export type TourId = "accounts" | "campaigns" | "lists" | "inbox" | "copilot";

export interface StepItem {
  title: string;
  body: string;
}

export interface FaqItem {
  q: string;
  a: string;
}

export type Block =
  | { type: "heading"; id: string; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; items: string[] }
  | { type: "steps"; items: StepItem[] }
  | { type: "callout"; tone: CalloutTone; title?: string; text: string }
  | { type: "checklist"; title?: string; items: string[] }
  | { type: "tryIt"; label: string; to: string; note?: string; tour?: TourId }
  | { type: "diagram"; id: DiagramId; caption: string }
  | { type: "faq"; items: FaqItem[] };

/** The step of the Getting started path a guide belongs to. */
export type PathStepId = "linkedin" | "email" | "list" | "sequence" | "campaign" | "start" | "reply";

export interface Guide {
  slug: string;
  title: string;
  summary: string;
  topic: GuideTopic;
  /** Reading time in minutes; a test keeps it within one minute of the word count. */
  minutes: number;
  icon: GuideIconName;
  /** Shown on the Getting started path and as a tag on the page. */
  pathStep?: PathStepId;
  /** A guided tour ("Show me") that belongs to this guide. */
  tour?: TourId;
  blocks: Block[];
}
