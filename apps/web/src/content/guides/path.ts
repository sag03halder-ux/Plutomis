import type { PathStepId } from "./types";

/**
 * The Getting started path: six steps and one optional one, in the order most people do them. Each step says what it is, why it matters and where to do
 * it. Its live status comes from lib/guides/path.ts (real workspace data) and is left out when there is no reliable signal.
 */
export interface PathStepDef {
  id: PathStepId;
  title: string;
  /** One plain line about the step. */
  summary: string;
  /** The guide that teaches the step. */
  guide: string;
  /** Where to do it in the app. */
  to: string;
  action: string;
  /** Optional steps never become "Next". */
  optional?: boolean;
  /** There is no reliable workspace signal for this step, so the person marks it themselves. */
  manual?: boolean;
}

export const PATH_STEPS: PathStepDef[] = [
  { id: "linkedin", title: "Connect LinkedIn", summary: "The account your messages go out from.", guide: "connect-linkedin", to: "/accounts", action: "Open accounts" },
  { id: "email", title: "Connect your email", summary: "Optional. For email follow-ups and email replies in the Inbox.", guide: "connect-email", to: "/accounts?tab=email", action: "Open accounts", optional: true },
  { id: "list", title: "Build a list of people", summary: "Search LinkedIn, upload a CSV or sync your connections.", guide: "build-first-list", to: "/lists", action: "Open lists" },
  { id: "sequence", title: "Write your messages", summary: "A connection note and a follow-up, in the Message library or in a campaign.", guide: "write-messages", to: "/templates", action: "Open the Message library" },
  { id: "campaign", title: "Create a campaign", summary: "Pick the list and the account that sends.", guide: "launch-first-campaign", to: "/campaigns", action: "Open campaigns" },
  { id: "start", title: "Start the campaign", summary: "Always your click. You can pause at any time.", guide: "launch-first-campaign", to: "/campaigns", action: "Open campaigns" },
  { id: "reply", title: "Handle your first reply", summary: "Answer from the Inbox. Nothing sends until you press Send.", guide: "handle-replies", to: "/inbox", action: "Open the Inbox", manual: true },
];
