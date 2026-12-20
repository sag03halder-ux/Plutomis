import type { Guide } from "./types";

export const yourTeam: Guide = {
  slug: "your-team",
  title: "Your team",
  summary: "Invite people, understand roles and seats, and use workspaces to keep work apart.",
  topic: "team",
  minutes: 2,
  icon: "users",
  blocks: [
    { type: "paragraph", text: "You can work alone or with a team. Three ideas cover it: members and their roles, seats for LinkedIn accounts, and workspaces that keep different work apart." },
    { type: "heading", id: "members", text: "Invite members" },
    { type: "steps", items: [
      { title: "Open Members", body: "Go to [Members](/members-settings). You can also reach it from Settings." },
      { title: "Send an invite", body: "Enter an email address and, if you like, a name. Choose a role, Member or Admin, and choose which workspaces they can open." },
      { title: "They accept by email", body: "The person gets an email with a link to join your organization. Until they accept, the invite stays pending." },
    ] },
    { type: "tryIt", label: "Open Members", to: "/members-settings", note: "An invite is only sent when you press Send invite." },
    { type: "heading", id: "roles", text: "Roles" },
    { type: "diagram", id: "team-roles", caption: "Roles on the Members page and what they mean in practice." },
    { type: "list", items: [
      "**Owner**: owns the organization. Sees every member. Owners and admins can change another member's role from the row menu.",
      "**Admin**: manages the workspace, invites people and sees the members they invited plus the existing team. Some settings, such as Branding and Pluto's settings, are for admins and owners.",
      "**Member**: does the daily work. On the Members page a member sees only themselves.",
      "**Viewer**: some workspaces have a read only role. Viewers can read pages but not change them. The screens say so, for example when a button is disabled.",
    ] },
    { type: "callout", tone: "why", title: "Privacy on the Members page", text: "Members invited by other admins are private to those admins. The organization owner and super admins can see everyone. The page shows a banner when your view is limited." },
    { type: "heading", id: "seats", text: "Seats" },
    { type: "paragraph", text: "Each connected LinkedIn account uses a seat. The seat bar on [LinkedIn accounts](/accounts) shows how many are used, counted across all your workspaces. If you connect more accounts than you have seats, it tells you, and you can add seats in [Billing](/billing). Inviting a teammate is not what uses a seat. Connecting an account is." },
    { type: "heading", id: "workspaces", text: "Workspaces" },
    { type: "paragraph", text: "A workspace holds LinkedIn accounts, lists, campaigns and everything else for one purpose, for example one brand or one client. Use the workspace switcher at the top of the sidebar to move between them or to create a new one. Each invitation says which workspaces the person can open." },
    { type: "callout", tone: "tip", title: "Working together in the Inbox", text: "In the Inbox you can assign a conversation to a teammate, so it is clear who answers. Messages and Tasks in the sidebar are there for talking and to-dos inside the team." },
    { type: "faq", items: [
      { q: "Where do I add seats?", a: "In [Billing](/billing). The seat bar on the accounts page tells you when you need more." },
      { q: "Where do I change my own password?", a: "In Settings, under Account." },
    ] },
    { type: "checklist", title: "Before you move on", items: [
      "I know the difference between Admin and Member.",
      "I know seats count LinkedIn accounts, not people.",
      "I know how to switch workspace.",
    ] },
  ],
};
