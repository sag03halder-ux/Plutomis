"use client";

import { Link } from "react-router-dom";
import { Check, Loader2, Lock, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AccountProvider } from "./types";

const COPY: Record<AccountProvider, { title: string; lead: string; points: string[]; connect: string; guide: { to: string; label: string } }> = {
  linkedin: {
    title: "Connect your first LinkedIn account",
    lead: "Campaigns send from a LinkedIn account. Plutomis only acts when you start a campaign or turn on an automation, and never faster than the limits you set.",
    points: [
      "You sign in to LinkedIn on a separate secure page, then come back here.",
      "You choose how much it may do each week: connection requests, messages and InMails.",
      "You can disconnect it at any time from this page.",
    ],
    connect: "Connect LinkedIn",
    guide: { to: "/guides/connect-linkedin", label: "Read: Connect LinkedIn safely" },
  },
  email: {
    title: "Connect your first mailbox",
    lead: "Email campaigns send from your own mailbox, so replies land where you already read them. You choose how many it may send each day.",
    points: [
      "Works with Gmail, Outlook and any SMTP mailbox. For Gmail and Outlook use an app password.",
      "Warmup raises the daily limit slowly on a new mailbox, if you turn it on.",
      "You can pause it or disconnect it at any time from this page.",
    ],
    connect: "Connect email",
    guide: { to: "/guides/connect-email", label: "Read: Connect your email" },
  },
};

/** A small drawing made of tokens: an account card, a limit bar and a message on its way. */
function Illustration() {
  return (
    <svg viewBox="0 0 220 120" role="img" aria-label="An account with a weekly limit bar and a message leaving it" className="h-28 w-auto">
      <rect x="8" y="14" width="124" height="92" rx="12" className="fill-card stroke-border" strokeWidth="1.5" />
      <circle cx="36" cy="42" r="14" className="fill-muted" />
      <rect x="58" y="34" width="56" height="6" rx="3" className="fill-muted-foreground/40" />
      <rect x="58" y="46" width="36" height="5" rx="2.5" className="fill-muted" />
      <rect x="24" y="72" width="92" height="6" rx="3" className="fill-muted" />
      <rect x="24" y="72" width="46" height="6" rx="3" className="fill-info" />
      <rect x="24" y="86" width="60" height="5" rx="2.5" className="fill-muted" />
      <path d="M138 60 C 154 60, 154 40, 170 40" className="stroke-border" strokeWidth="1.5" fill="none" strokeDasharray="3 4" />
      <rect x="164" y="22" width="48" height="34" rx="10" className="fill-info/15 stroke-info" strokeWidth="1.5" />
      <rect x="173" y="32" width="30" height="4" rx="2" className="fill-info/70" />
      <rect x="173" y="41" width="20" height="4" rx="2" className="fill-info/40" />
      <circle cx="190" cy="86" r="14" className="fill-success-bg stroke-success" strokeWidth="1.5" />
      <path d="M183.5 86.5 l4.5 4.5 l8.5 -9" className="stroke-success" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function EmptyAccounts({ provider, onConnect, connecting, canConnect, blockedLabel = "Upgrade to connect" }: { provider: AccountProvider; onConnect: () => void; connecting: boolean; canConnect: boolean; blockedLabel?: string }) {
  const c = COPY[provider];
  return (
    <section aria-labelledby={`empty-${provider}`} className="rounded-lg border border-dashed bg-card p-6 md:p-10">
      <div className="mx-auto flex max-w-xl flex-col items-center gap-5 text-center">
        <Illustration />
        <div className="flex flex-col gap-2">
          <h2 id={`empty-${provider}`} className="text-lg font-semibold">
            {c.title}
          </h2>
          <p className="text-sm text-muted-foreground">{c.lead}</p>
        </div>
        <ul className="flex w-full max-w-md flex-col gap-2 text-left text-sm">
          {c.points.map((p) => (
            <li key={p} className="flex items-start gap-2.5">
              <span aria-hidden className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success-bg text-success-fg">
                <Check className="size-3" />
              </span>
              <span>{p}</span>
            </li>
          ))}
        </ul>
        <div className="flex flex-col items-center gap-1">
          <Button onClick={onConnect} disabled={connecting || !canConnect}>
            {connecting ? <Loader2 className="size-4 animate-spin" /> : canConnect ? <Plus className="size-4" /> : <Lock className="size-4" />}
            {connecting ? "Connecting" : canConnect ? c.connect : blockedLabel}
          </Button>
          <Button asChild variant="link" size="sm">
            <Link to={c.guide.to}>{c.guide.label}</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
