import type { Guide } from "./types";

export const welcome: Guide = {
  slug: "welcome",
  title: "Welcome to Plutomis",
  summary: "What Plutomis does, the big picture and the words you will see.",
  topic: "basics",
  minutes: 2,
  icon: "sparkles",
  blocks: [
    { type: "paragraph", text: "Plutomis helps you reach the right people on LinkedIn and by email, handle the replies and book the calls. You stay in charge: it prepares and paces the work, and you press the buttons that matter." },
    { type: "heading", id: "big-picture", text: "The big picture" },
    { type: "diagram", id: "big-picture", caption: "Four things happen, in this order. Pluto can help with each of them." },
    { type: "steps", items: [
      { title: "Find people", body: "Build a **list** of people you want to talk to. You can search LinkedIn, upload a CSV file or sync your connections." },
      { title: "Message them from your accounts", body: "A **campaign** sends a connection request and follow-up messages from a LinkedIn account you connected, at a pace you control." },
      { title: "Handle replies", body: "Replies from LinkedIn and your email land in one **Inbox**. You read them and answer. Nothing is sent for you." },
      { title: "Book meetings", body: "Share a booking link or offer times from the Inbox. Booked meetings show up in your **Calendar**." },
    ] },
    { type: "callout", tone: "why", title: "You are always the one who presses the button", text: "Starting a campaign, sending a reply, connecting an account and deleting data are always a deliberate click from you. Pluto only prepares drafts and plans for you to approve." },
    { type: "heading", id: "words", text: "The words you will see" },
    { type: "list", items: [
      "**Account**: a LinkedIn account you connected (or an email mailbox). Messages go out from it. Find them in [LinkedIn accounts](/accounts).",
      "**List**: a group of people to contact. Some screens still call it a lead sheet. Find them in [Lists](/lists).",
      "**Campaign**: the plan that runs for one list from one or more accounts. It is created as a draft and only runs after you start it. See [Campaigns](/campaigns).",
      "**Sequence**: the messages inside a campaign, from the connection request to the follow-ups. In the app this is the Campaign Flow tab.",
      "**Funnel**: how far people get, for example invited, accepted, replied. See [Funnels](/funnels).",
      "**Pluto**: the assistant you can ask in plain words. It prepares drafts and plans. See [Meet Pluto](/guides/meet-copilot).",
    ] },
    { type: "heading", id: "ten-minutes", text: "Your first ten minutes" },
    { type: "paragraph", text: "The [Getting started path](/guides) lists six steps (plus an optional one) and ticks them off from your real workspace as you go. A good first session is: connect LinkedIn, make a small list, write two messages and create a campaign. Starting it can wait until you are happy." },
    { type: "tryIt", label: "See the Getting started path", to: "/guides", note: "Each step shows if it is done, using what is already in your workspace." },
    { type: "checklist", title: "Before you move on", items: [
      "I know the four things Plutomis does: find, message, reply, meet.",
      "I know a campaign only runs after I press Start.",
      "I know where to ask for help: Pluto, or the Guides.",
    ] },
  ],
};
