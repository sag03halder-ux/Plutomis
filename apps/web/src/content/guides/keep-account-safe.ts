import type { Guide } from "./types";

export const keepAccountSafe: Guide = {
  slug: "keep-account-safe",
  title: "Keep your account safe",
  summary: "Limits, pacing, good habits and what to do if LinkedIn warns or restricts your account.",
  topic: "team",
  minutes: 3,
  icon: "shield",
  blocks: [
    { type: "paragraph", text: "Your LinkedIn account is valuable, and LinkedIn decides what it allows. Plutomis cannot promise that an account will never be restricted. What it can do is keep you inside limits, spread activity out and stop when something looks wrong." },
    { type: "heading", id: "built-in", text: "What Plutomis does for you" },
    { type: "list", items: [
      "**Weekly limits per account** for connection requests, messages and InMails, each between 10 and 200. The server refuses values outside that range, for a person and for Pluto alike.",
      "**A daily number** worked out from the weekly one: weekly divided by seven, rounded down. Daily counts reset at midnight UTC.",
      "**Working days and hours** on every campaign. Campaigns only act inside them.",
      "**Small steps, not bursts.** Work runs every few minutes and stops for the day when the daily number is reached.",
      "**Only connected accounts send.** If an account is not Active, campaigns that use it wait.",
      "**You start and stop.** No campaign starts without your click.",
    ] },
    { type: "diagram", id: "weekly-limits", caption: "Lower weekly limits mean a lower daily number." },
    { type: "heading", id: "habits", text: "Habits that help" },
    { type: "steps", items: [
      { title: "Start low, raise slowly", body: "A new account, or one that has been quiet, should start below the default of 100 a week. Raise a limit only after a few quiet, healthy weeks." },
      { title: "Keep lists tight", body: "People who fit are more likely to accept and less likely to report you. A small, well chosen list beats a large one." },
      { title: "Write like a person", body: "Short, specific, honest messages. Do not send the same long pitch to everyone." },
      { title: "Be consistent", body: "Regular working hours on weekdays look more natural than bursts at odd times. Use the Schedule tab." },
      { title: "Tidy pending requests", body: "In Campaign Flow the Withdraw Connection Request step shows as on, set to 7 days, for a new campaign. It clears old unanswered requests. Check it before you turn it off." },
      { title: "One tool per account", body: "Running other automation tools on the same LinkedIn account at the same time adds to its activity. Keep to one." },
    ] },
    { type: "callout", tone: "why", title: "Why not the maximum?", text: "200 is the highest Plutomis allows, not a target. LinkedIn can change its own rules without notice, so the safest number is usually lower than the maximum." },
    { type: "heading", id: "warning", text: "If LinkedIn warns or restricts the account" },
    { type: "paragraph", text: "Signs include a warning when you open LinkedIn, a request to verify it is you, or an account that shows Reconnect required or Inactive in Plutomis." },
    { type: "steps", items: [
      { title: "Pause the campaigns that use the account", body: "Open [Campaigns](/campaigns) and pause them. Pausing is your click and stops new actions. Do not delete anything." },
      { title: "Open LinkedIn yourself", body: "Sign in at linkedin.com and do what it asks, such as verifying your identity. Plutomis cannot lift a restriction. Only LinkedIn can." },
      { title: "Lower the limits", body: "In the account's settings on [LinkedIn accounts](/accounts) lower the weekly limits before you start again." },
      { title: "Reconnect if asked", body: "If the account shows Reconnect required, use Reconnect from its menu." },
      { title: "Resume gently", body: "Resume campaigns once the account is Active and LinkedIn is happy. Watch the first days." },
    ] },
    { type: "callout", tone: "careful", title: "Do not push through a warning", text: "Reconnecting again and again, or raising limits to catch up, makes things worse. If LinkedIn restricts the account, stop and follow LinkedIn's steps." },
    { type: "faq", items: [
      { q: "Where do I see how much an account has sent?", a: "The account settings show its limits. The Today page has a Capacity today card." },
      { q: "Will Pluto raise my limits?", a: "No. Changing limits is something only you can do, and the maximum cannot be raised from the app." },
    ] },
    { type: "checklist", title: "Before you move on", items: [
      "My weekly limits are below the maximum.",
      "My campaigns have working days and hours.",
      "I know to pause, check LinkedIn and lower limits if there is a warning.",
    ] },
  ],
};
