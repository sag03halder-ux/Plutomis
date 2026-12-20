import type { Guide } from "./types";

export const connectLinkedin: Guide = {
  slug: "connect-linkedin",
  title: "Connect LinkedIn safely",
  summary: "What connecting does, how limits protect your account and what to do when it asks you to sign in again.",
  topic: "basics",
  minutes: 3,
  icon: "linkedin",
  pathStep: "linkedin",
  tour: "accounts",
  blocks: [
    { type: "paragraph", text: "Campaigns send from a LinkedIn account that you connect. Connecting is a one time sign in on a secure page. After that Plutomis acts on your behalf, inside limits you set." },
    { type: "heading", id: "what-it-means", text: "What connecting means" },
    { type: "diagram", id: "connect-flow", caption: "You press Connect, sign in on the secure page, and come back to your accounts." },
    { type: "steps", items: [
      { title: "Open LinkedIn accounts", body: "Go to [LinkedIn accounts](/accounts). You need an active plan or a running trial to connect. Without one the button says Upgrade to Connect." },
      { title: "Press Connect Account", body: "You are sent to a sign in page run by our LinkedIn connection provider, Unipile. You sign in there. When it finishes you land back in Plutomis." },
      { title: "Wait for the confirmation", body: "A short screen confirms the account and then takes you to the accounts list. The account shows as Active." },
    ] },
    { type: "callout", tone: "why", title: "Seats", text: "Each connected LinkedIn account uses one seat. The seat bar on the accounts page counts accounts across all your workspaces. If you connect more accounts than you have seats, it tells you, and you can add seats in Billing." },
    { type: "tryIt", label: "Open LinkedIn accounts", to: "/accounts", tour: "accounts", note: "Nothing connects until you press the button yourself." },
    { type: "heading", id: "what-it-does", text: "What Plutomis does with your account" },
    { type: "list", items: [
      "Looks at people's public profiles, sends connection requests, and sends messages and InMails to the people on your campaigns' lists.",
      "Reacts to a post or endorses a skill only when you switch those steps on in a campaign.",
      "Reads your conversations so they show up in the Inbox.",
    ] },
    { type: "paragraph", text: "It does not edit your LinkedIn profile. Campaigns never post on your feed. Posts and comments only happen if you set up the Content tools (Posts and Engagement) yourself, and those have their own limits." },
    { type: "heading", id: "limits", text: "Limits keep your account safe" },
    { type: "diagram", id: "weekly-limits", caption: "Each account has weekly limits for connection requests, messages and InMails. They are split into a daily number." },
    { type: "paragraph", text: "Open an account's settings (Limits tab). Pick a pace: Gentle (50 a week), Balanced (100, the usual) or Faster (150), or choose Custom to set each limit yourself. The three limits are connection requests, messages and InMails. Each can be set from 10 to 200 a week, and the default is 100. The server enforces the same range, so nobody can set it higher, including Pluto." },
    { type: "list", items: [
      "The daily number is the weekly limit divided by seven, rounded down. 100 a week means 14 a day.",
      "Daily limits are counted in UTC and reset at midnight UTC.",
      "Campaigns only work on the days and hours you set in their Schedule tab.",
      "Plutomis sends in small steps through the day. It does not send everything at once.",
    ] },
    { type: "callout", tone: "tip", title: "Start gently", text: "If the account is new, or you have not used LinkedIn much lately, start below the default and raise the limits slowly. LinkedIn sets its own rules and can change them, so a lower number is always the safer choice." },
    { type: "heading", id: "reconnect", text: "When the account needs you" },
    { type: "paragraph", text: "Sometimes LinkedIn asks for a fresh sign in. The account then shows Reconnect required, and the Today page lists it under Needs you. Campaigns that send through that account wait until it is connected again." },
    { type: "steps", items: [
      { title: "Open the account's menu", body: "On [LinkedIn accounts](/accounts) find the account and open its menu." },
      { title: "Choose Reconnect", body: "You sign in on the same secure page. The account becomes Active and the waiting campaigns continue." },
    ] },
    { type: "callout", tone: "careful", title: "Delete means disconnect", text: "Delete on an account disconnects it from Plutomis. It asks you to confirm and says it cannot be undone. Campaigns that used the account cannot send until you pick another one." },
    { type: "faq", items: [
      { q: "Does Plutomis see my LinkedIn password?", a: "You sign in on the connection provider's page, not on a Plutomis form. After sign in, Plutomis receives a reference to the account, not your password." },
      { q: "Can I connect more than one account?", a: "Yes, if you have a seat for each. A campaign can send from more than one account for most list types." },
      { q: "Does Pluto connect accounts?", a: "No. Connecting, disconnecting and changing limits are things only you can do." },
    ] },
    { type: "checklist", title: "Before you move on", items: [
      "My account shows as Active.",
      "I looked at the weekly limits and kept them gentle.",
      "I know that Reconnect required means LinkedIn asked me to sign in again.",
    ] },
  ],
};
