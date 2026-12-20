import type { ComponentType, ReactNode } from "react";
import {
  ArrowRightIcon,
  BellIcon,
  CalendarCheck2Icon,
  CalendarDaysIcon,
  CheckIcon,
  CircleDashedIcon,
  InboxIcon,
  LinkedinIcon,
  ListChecksIcon,
  LockIcon,
  MailIcon,
  SendIcon,
  SparklesIcon,
  UserRoundIcon,
} from "lucide-react";
import { DIAGRAM_IDS, type DiagramId } from "@/content/guides/types";
import { cn } from "@/lib/utils";

/**
 * Diagrams drawn in code. They copy the shape of the real screens (tabs, cards, chips, buttons) so they cannot go stale the way a screenshot
 * does, and they use the same colour tokens, so dark mode and the brand colour follow. They are pictures, not controls: the frame is
 * announced by its caption and everything inside is hidden from screen readers.
 */

export function DiagramFrame({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <figure className={cn("my-1 rounded-xl border bg-muted/30 p-3 sm:p-5", className)}>
      <div role="img" aria-label={label}>
        <div aria-hidden className="pointer-events-none select-none">{children}</div>
      </div>
      <figcaption className="mt-3 text-xs text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

const Mini = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cn("rounded-lg border bg-card text-card-foreground", className)}>{children}</div>
);

const Pill = ({ tone = "neutral", children }: { tone?: "neutral" | "success" | "info" | "warning" | "primary"; children: ReactNode }) => (
  <span
    className={cn(
      "inline-flex h-5 items-center whitespace-nowrap rounded-full px-2 text-[11px] font-medium",
      tone === "neutral" && "bg-muted text-muted-foreground",
      tone === "success" && "bg-success-bg text-success-fg",
      tone === "info" && "bg-info-bg text-info-fg",
      tone === "warning" && "bg-warning-bg text-warning-fg",
      tone === "primary" && "bg-primary/10 text-primary",
    )}
  >
    {children}
  </span>
);

const Arrow = ({ down }: { down?: boolean }) => (
  <ArrowRightIcon className={cn("size-4 shrink-0 text-muted-foreground", down && "rotate-90 sm:rotate-0")} />
);

function Flow({ nodes }: { nodes: { icon: ReactNode; title: string; text: string }[] }) {
  return (
    <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
      {nodes.map((n, i) => (
        <div key={n.title} className="flex flex-col items-center gap-2 sm:min-w-0 sm:flex-1 sm:flex-row">
          <Mini className="w-full p-3 sm:flex-1">
            <div className="flex items-center gap-2">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">{n.icon}</span>
              <span className="text-sm font-semibold leading-tight">{n.title}</span>
            </div>
            <p className="mt-1.5 text-xs leading-snug text-muted-foreground">{n.text}</p>
          </Mini>
          {i < nodes.length - 1 && <Arrow down />}
        </div>
      ))}
    </div>
  );
}

// 1 ------------------------------------------------------------------------------------------------------------------------------
function BigPicture() {
  return (
    <Flow
      nodes={[
        { icon: <ListChecksIcon className="size-4" />, title: "Find people", text: "Build a list from a search, a CSV or your connections." },
        { icon: <SendIcon className="size-4" />, title: "Message them", text: "A campaign sends from your account at your pace." },
        { icon: <InboxIcon className="size-4" />, title: "Handle replies", text: "LinkedIn and email replies in one Inbox." },
        { icon: <CalendarDaysIcon className="size-4" />, title: "Book meetings", text: "A booking link, and your Calendar." },
      ]}
    />
  );
}

// 2 ------------------------------------------------------------------------------------------------------------------------------
function ConnectFlow() {
  return (
    <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
      <Mini className="w-full p-3 sm:flex-1">
        <p className="text-xs font-medium text-muted-foreground">1. In Plutomis</p>
        <div className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground"><LinkedinIcon className="size-3.5" /> Connect Account</div>
      </Mini>
      <Arrow down />
      <Mini className="w-full p-3 sm:flex-1">
        <p className="text-xs font-medium text-muted-foreground">2. Secure sign in page</p>
        <div className="mt-2 space-y-1.5">
          <div className="h-6 rounded border bg-background px-2 text-[11px] leading-6 text-muted-foreground">Email</div>
          <div className="flex h-6 items-center gap-1 rounded border bg-background px-2 text-[11px] text-muted-foreground"><LockIcon className="size-3" /> Password</div>
        </div>
      </Mini>
      <Arrow down />
      <Mini className="w-full p-3 sm:flex-1">
        <p className="text-xs font-medium text-muted-foreground">3. Back in Plutomis</p>
        <div className="mt-2 flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-full bg-muted"><UserRoundIcon className="size-4 text-muted-foreground" /></span>
          <span className="text-xs font-medium">Your account</span>
          <Pill tone="success">Active</Pill>
        </div>
      </Mini>
    </div>
  );
}

// 3 ------------------------------------------------------------------------------------------------------------------------------
function Slider({ label, value, min = 10, max = 200 }: { label: string; value: number; min?: number; max?: number }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-muted-foreground">{value} a week</span>
      </div>
      <div className="relative mt-2 h-1.5 rounded-full bg-muted">
        <div className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: `${pct}%` }} />
        <div className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-background" style={{ left: `${pct}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground"><span>{min}</span><span>{max}</span></div>
    </div>
  );
}
function WeeklyLimits() {
  return (
    <Mini className="mx-auto max-w-md space-y-4 p-4">
      <p className="text-sm font-semibold">Interaction limits per week</p>
      <Slider label="Connection requests" value={100} />
      <Slider label="Messages" value={100} />
      <Slider label="InMails" value={100} />
      <div className="rounded-md bg-info-bg px-3 py-2 text-xs text-info-fg">100 a week is about 14 a day (100 divided by 7, rounded down). Daily counts reset at midnight UTC.</div>
    </Mini>
  );
}

// 4 ------------------------------------------------------------------------------------------------------------------------------
function ListSources() {
  const tiles = ["LinkedIn search", "LinkedIn URL search", "Sales Navigator", "Post engagers", "Custom list (CSV)", "Existing connections", "Incoming invitations", "Sent connection requests"];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {tiles.map((t, i) => (
        <Mini key={t} className={cn("flex min-h-14 items-center gap-2 p-2.5", i === 4 && "border-primary ring-1 ring-primary/40")}>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><ListChecksIcon className="size-3.5" /></span>
          <span className="text-xs font-medium leading-tight">{t}</span>
        </Mini>
      ))}
    </div>
  );
}

// 5 ------------------------------------------------------------------------------------------------------------------------------
const Var = ({ children }: { children: ReactNode }) => <span className="rounded bg-primary/10 px-1 font-medium text-primary">{children}</span>;
function MessageEditor() {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Mini className="p-3">
        <div className="flex items-center justify-between"><Pill tone="neutral">Connection note</Pill><span className="text-[11px] tabular-nums text-muted-foreground">96 / 300</span></div>
        <p className="mt-2 text-xs leading-relaxed">Hi <Var>{"{{first_name}}"}</Var>, I came across your work at <Var>{"{{company}}"}</Var> and would like to connect.</p>
        <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-2">
          {["First name", "Company", "Job title"].map((v) => <span key={v} className="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">{v}</span>)}
        </div>
      </Mini>
      <Mini className="bg-muted/40 p-3">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Preview for a real person</p>
        <p className="mt-2 text-xs leading-relaxed">Hi Priya, I came across your work at Northwind and would like to connect.</p>
        <p className="mt-2 text-[11px] text-success-fg">All variables filled in</p>
      </Mini>
    </div>
  );
}

// 6 ------------------------------------------------------------------------------------------------------------------------------
function SequenceTimeline() {
  const steps = [
    { title: "Connection request", text: "With an optional note", tag: "First" },
    { title: "They accept", text: "You are connected", tag: "Then" },
    { title: "Follow-up message", text: "Sent after a delay you set (days and hours)", tag: "After the delay" },
    { title: "Another follow-up", text: "Add as many as you need, each with its own delay", tag: "Later" },
  ];
  return (
    <ol className="space-y-0">
      {steps.map((s, i) => (
        <li key={s.title} className="flex gap-3">
          <div className="flex flex-col items-center">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border bg-card text-[11px] font-semibold tabular-nums">{i + 1}</span>
            {i < steps.length - 1 && <span className="w-px flex-1 bg-border" />}
          </div>
          <div className="pb-4">
            <p className="text-sm font-medium leading-6">{s.title} <Pill tone="neutral">{s.tag}</Pill></p>
            <p className="text-xs text-muted-foreground">{s.text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

// 7 ------------------------------------------------------------------------------------------------------------------------------
function CampaignTabs() {
  const tabs = ["Overview", "Targeting", "Audience", "Campaign Flow", "Bot", "Schedule", "Preview"];
  return (
    <Mini className="p-3">
      <div className="flex gap-1 overflow-hidden rounded-lg bg-muted p-1">
        {tabs.map((t, i) => <span key={t} className={cn("whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium", i === 0 ? "bg-background shadow-sm" : "text-muted-foreground")}>{t}</span>)}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <div><p className="text-sm font-semibold">Setup</p><p className="text-xs text-muted-foreground">4 of 5 done</p></div>
        <span className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground opacity-50">Start campaign</span>
      </div>
    </Mini>
  );
}

// 8 ------------------------------------------------------------------------------------------------------------------------------
function StartChecklist() {
  const rows: { label: string; detail: string; state: "done" | "block" | "optional" }[] = [
    { label: "Sender", detail: "Your LinkedIn account", state: "done" },
    { label: "Audience", detail: "Founders list, 120 leads", state: "done" },
    { label: "Connection note", detail: "Optional. Without one the request goes out with no note.", state: "optional" },
    { label: "Follow-up message", detail: "Write at least one, so people are messaged after accepting.", state: "block" },
    { label: "Working hours", detail: "Set", state: "done" },
  ];
  return (
    <Mini className="mx-auto max-w-lg p-4">
      <div className="flex items-start justify-between gap-3">
        <div><p className="text-sm font-semibold">Setup</p><p className="text-xs text-muted-foreground">3 of 5 done</p></div>
        <div className="text-right">
          <span className="inline-flex rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground opacity-50">Start campaign</span>
          <p className="mt-1 text-[11px] text-muted-foreground">Waiting for: follow-up message</p>
        </div>
      </div>
      <ul className="mt-3 divide-y">
        {rows.map((r) => (
          <li key={r.label} className="flex items-start gap-3 py-2">
            <span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border", r.state === "done" ? "border-success bg-success text-white" : r.state === "block" ? "border-warning text-warning" : "text-muted-foreground")}>
              {r.state === "done" ? <CheckIcon className="size-3" /> : <CircleDashedIcon className="size-3" />}
            </span>
            <div className="min-w-0"><p className="text-xs font-medium">{r.label}{r.state === "optional" && <span className="ml-1 font-normal text-muted-foreground">(optional)</span>}</p><p className="text-[11px] text-muted-foreground">{r.detail}</p></div>
          </li>
        ))}
      </ul>
    </Mini>
  );
}

// 9 ------------------------------------------------------------------------------------------------------------------------------
function InboxViews() {
  const views = ["Needs reply", "Bot drafts", "Waiting on them", "Snoozed", "Done", "All"];
  return (
    <Mini className="overflow-hidden">
      <div className="flex gap-1 overflow-hidden border-b bg-muted/40 p-1.5">
        {views.map((v, i) => <span key={v} className={cn("whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium", i === 0 ? "bg-background shadow-sm" : "text-muted-foreground")}>{v}</span>)}
      </div>
      <div className="grid sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="divide-y border-b sm:border-b-0 sm:border-r">
          {[["Priya N.", "Sounds good, can we talk Thursday?", "Wants a meeting", "success"], ["Marcus T.", "What does pricing look like?", "Question", "info"]].map(([n, m, c, t]) => (
            <div key={n} className="p-2.5"><div className="flex items-center justify-between"><span className="text-xs font-semibold">{n}</span><Pill tone={t as "success" | "info"}>{c}</Pill></div><p className="mt-0.5 truncate text-[11px] text-muted-foreground">{m}</p></div>
          ))}
        </div>
        <div className="p-2.5">
          <div className="rounded-lg border p-2"><p className="text-[11px] text-muted-foreground">Write a message. Type @ for a snippet.</p><p className="mt-4 text-[11px] text-muted-foreground">Sending as your LinkedIn account</p></div>
          <div className="mt-2 flex items-center justify-between">
            <div className="flex gap-1.5"><span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"><SparklesIcon className="size-3" /> Suggest</span><span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"><CalendarDaysIcon className="size-3" /> Offer times</span></div>
            <span className="rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground">Send</span>
          </div>
          <p className="mt-1.5 text-[10px] text-muted-foreground">Only this button, or Ctrl or Cmd with Enter, sends.</p>
        </div>
      </div>
    </Mini>
  );
}

// 10 -----------------------------------------------------------------------------------------------------------------------------
function BookingFlow() {
  return (
    <Flow
      nodes={[
        { icon: <UserRoundIcon className="size-4" />, title: "Visitor", text: "Opens your booking page and picks a time you offer." },
        { icon: <CalendarCheck2Icon className="size-4" />, title: "Your calendar", text: "With Google connected: an event, a guest invite and a Meet link." },
        { icon: <MailIcon className="size-4" />, title: "Their email", text: "Google's invitation, sent when Google Calendar is connected." },
        { icon: <BellIcon className="size-4" />, title: "You", text: "A notification in the bell: New meeting booked." },
      ]}
    />
  );
}

// 11 -----------------------------------------------------------------------------------------------------------------------------
function CopilotPlan() {
  return (
    <Mini className="mx-auto max-w-lg overflow-hidden">
      <div className="flex items-center gap-2 border-b px-4 py-2 text-xs font-medium text-muted-foreground"><ListChecksIcon className="size-3.5" /><span className="flex-1">Plan (an example)</span><Pill tone="success">Low risk</Pill></div>
      <div className="px-4 py-3"><p className="text-sm font-medium">Draft a campaign for heads of sales</p><p className="mt-0.5 text-xs text-muted-foreground">Makes a draft. Nothing is sent or started.</p></div>
      <ul className="divide-y border-y">
        {["Create a draft campaign", "Write a connection note and two follow-ups", "Set working hours"].map((s) => (
          <li key={s} className="flex items-center gap-2 px-4 py-2 text-xs"><CircleDashedIcon className="size-3.5 text-muted-foreground" />{s}</li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <p className="text-xs text-muted-foreground">Nothing has run.</p>
        <div className="flex gap-1.5"><span className="rounded-md px-2.5 py-1 text-xs text-muted-foreground">Cancel</span><span className="rounded-md border px-2.5 py-1 text-xs">Step by step</span><span className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground">Approve and run</span></div>
      </div>
    </Mini>
  );
}

// 12 -----------------------------------------------------------------------------------------------------------------------------
function BrainMap() {
  return (
    <div className="grid items-center gap-3 sm:grid-cols-[1fr_auto_1fr]">
      <div className="space-y-2">
        <Mini className="p-3"><p className="text-sm font-semibold">Business profile</p><p className="text-xs text-muted-foreground">Company, audience, voice, red lines</p></Mini>
        <Mini className="p-3"><p className="text-sm font-semibold">Docs and SOPs</p><p className="text-xs text-muted-foreground">Playbooks, pricing, FAQ</p></Mini>
      </div>
      <div className="flex flex-col items-center gap-1 text-center"><ArrowRightIcon className="size-4 rotate-90 text-muted-foreground sm:rotate-0" /><span className="text-[11px] text-muted-foreground">you choose who reads what</span></div>
      <Mini className="divide-y">
        {[["Pluto", "Reads internal docs"], ["Reply bot", "Only what you mark shareable"], ["Booking bot", "Only what you mark shareable"], ["Content tools", "Voice and red lines"]].map(([a, b]) => (
          <div key={a} className="flex items-center justify-between gap-2 px-3 py-2"><span className="text-xs font-medium">{a}</span><span className="text-[11px] text-muted-foreground">{b}</span></div>
        ))}
      </Mini>
    </div>
  );
}

// 13 -----------------------------------------------------------------------------------------------------------------------------
function WorkingHours() {
  const days = [["Mon", true], ["Tue", true], ["Wed", true], ["Thu", true], ["Fri", true], ["Sat", false], ["Sun", false]] as const;
  return (
    <Mini className="mx-auto max-w-md p-4">
      <p className="text-sm font-semibold">Working hours</p>
      <div className="mt-3 space-y-1.5">
        {days.map(([d, on]) => (
          <div key={d} className="flex items-center gap-3">
            <span className="w-8 text-xs text-muted-foreground">{d}</span>
            <div className="relative h-4 flex-1 rounded bg-muted">{on && <div className="absolute inset-y-0 rounded bg-success/70" style={{ left: "33%", width: "34%" }} />}</div>
            <span className="w-24 text-right text-[11px] tabular-nums text-muted-foreground">{on ? "09:00 to 17:00" : "Off"}</span>
          </div>
        ))}
      </div>
    </Mini>
  );
}

// 14 -----------------------------------------------------------------------------------------------------------------------------
function TeamRoles() {
  const rows = [
    ["Owner", "Owns the organization. Sees every member and can change roles."],
    ["Admin", "Invites people, manages settings. Sees the members they invited."],
    ["Member", "Does the daily work. Sees only themselves on Members."],
    ["Viewer", "Read only where a workspace uses the role."],
  ];
  return (
    <Mini className="mx-auto max-w-lg divide-y">
      {rows.map(([r, t]) => (
        <div key={r} className="flex items-start gap-3 px-3 py-2.5"><Pill tone={r === "Owner" ? "primary" : "neutral"}>{r}</Pill><span className="text-xs leading-snug text-muted-foreground">{t}</span></div>
      ))}
    </Mini>
  );
}

export const DIAGRAMS: Record<DiagramId, ComponentType> = {
  "big-picture": BigPicture,
  "connect-flow": ConnectFlow,
  "weekly-limits": WeeklyLimits,
  "list-sources": ListSources,
  "message-editor": MessageEditor,
  "sequence-timeline": SequenceTimeline,
  "campaign-tabs": CampaignTabs,
  "start-checklist": StartChecklist,
  "inbox-views": InboxViews,
  "booking-flow": BookingFlow,
  "copilot-plan": CopilotPlan,
  "brain-map": BrainMap,
  "working-hours": WorkingHours,
  "team-roles": TeamRoles,
};

/** The ids this file registers, for the content test. */
export const REGISTERED_DIAGRAM_IDS = Object.keys(DIAGRAMS) as DiagramId[];
export { DIAGRAM_IDS };

export function Diagram({ id, caption }: { id: DiagramId; caption: string }) {
  const Comp = DIAGRAMS[id];
  if (!Comp) return null;
  return (
    <DiagramFrame label={caption}>
      <Comp />
    </DiagramFrame>
  );
}
