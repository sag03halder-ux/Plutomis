import type { Guide } from "./types";

export const connectEmail: Guide = {
  slug: "connect-email",
  title: "Connect your email",
  summary: "When an email account helps, how to connect a mailbox and what it is used for.",
  topic: "basics",
  minutes: 3,
  icon: "mail",
  pathStep: "email",
  blocks: [
    { type: "paragraph", text: "Email is optional. LinkedIn is where campaigns start. A connected mailbox adds two things: email follow-ups in a campaign, and email threads next to your LinkedIn conversations in the Inbox." },
    { type: "heading", id: "when", text: "When it helps" },
    { type: "list", items: [
      "You want a campaign to follow up by email as well as on LinkedIn.",
      "You want replies from people who write to that mailbox in the same Inbox as your LinkedIn replies.",
      "You prefer to keep the first contact on LinkedIn and move long conversations to email.",
    ] },
    { type: "paragraph", text: "If you only use LinkedIn, you can skip this guide." },
    { type: "heading", id: "connect", text: "Connect a mailbox" },
    { type: "paragraph", text: "Plutomis connects to a mailbox with its SMTP details for sending and IMAP for reading. For Gmail and Outlook you use an app password, not your normal password. Your email provider shows you how to create one." },
    { type: "steps", items: [
      { title: "Open the Email tab", body: "On [LinkedIn accounts](/accounts) switch to the Email tab and press Add Email. You need an active plan or a running trial, as with LinkedIn." },
      { title: "Fill in the sender", body: "Enter the email address and, if you like, a display name that recipients see." },
      { title: "Enter the SMTP details", body: "Host, port, whether it is a secure connection, user name and password. The dialog has a list of common presets for Gmail, Outlook and Microsoft 365, Yahoo and Zoho." },
      { title: "Press Test connection", body: "It checks the details and tells you if they work. Fix anything it flags before you connect." },
      { title: "Press Connect", body: "The mailbox appears in the Email tab." },
    ] },
    { type: "callout", tone: "tip", title: "IMAP is what reads replies", text: "Under Advanced you can set a custom IMAP server. Plutomis finds the IMAP settings for Gmail, Outlook and Yahoo on its own. Use the custom option only for other providers, or if finding them fails. IMAP is needed to sync the Sent folder and to notice replies." },
    { type: "heading", id: "warmup", text: "Warmup and limits" },
    { type: "paragraph", text: "The dialog has an option called warmup. When it is on, the daily send limit grows from 2 to 50 over 14 days so mailbox providers do not flag a new sender. It is off by default. A long established mailbox that already sends a lot does not need it." },
    { type: "paragraph", text: "In the mailbox settings you can change the sending name, the daily send limit (1 to 500, and the warmup schedule caps it while warmup is on) and whether the mailbox is Active or Paused. A paused mailbox is skipped." },
    { type: "tryIt", label: "Open the accounts page", to: "/accounts?tab=email", note: "Nothing is connected until you press Connect in the dialog." },
    { type: "heading", id: "use", text: "How a mailbox is used" },
    { type: "list", items: [
      "**Email follow-ups**: in a campaign's Campaign Flow tab, the Follow-up step has an Email Follow-up switch with its own messages.",
      "**The Inbox**: email threads show next to LinkedIn conversations. Replies go out with a short undo window, about ten seconds.",
    ] },
    { type: "callout", tone: "careful", title: "Use a mailbox you can afford to protect", text: "Cold email can affect how mailbox providers treat the address. Keep volumes modest, and consider a separate sending mailbox rather than your main one." },
    { type: "checklist", title: "Before you move on", items: [
      "I know email is optional.",
      "I used an app password if my provider asks for one.",
      "The Test connection check passed.",
    ] },
  ],
};
