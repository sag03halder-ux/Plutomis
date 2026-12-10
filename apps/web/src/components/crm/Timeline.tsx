"use client";

import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronRight, GitMerge, Handshake, Loader2, Mail, MessageSquare, Mic, Pencil, Send, SlidersHorizontal, UserCheck, UserPlus, Reply, Circle, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dayHeading, describeEvent } from "@/components/crm/crm-format";
import type { PropertyDefinition, TimelineEvent } from "@/lib/api/crm-api";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  linkedin_connection_sent: Send,
  linkedin_connection_accepted: UserCheck,
  linkedin_message_sent: MessageSquare,
  linkedin_message_received: MessageSquare,
  inmail_sent: Mail,
  email_sent: Mail,
  email_received: Mail,
  lead_added_to_campaign: UserPlus,
  lead_replied: Reply,
  property_changed: SlidersHorizontal,
  updated: Pencil,
  created: Handshake,
  status_changed: Handshake,
  merged: GitMerge,
  note_added: Mic,
};

const FILTERS: { value: string; label: string; actions: string[] | null }[] = [
  { value: "all", label: "All activity", actions: null },
  { value: "outreach", label: "Outreach", actions: ["linkedin_connection_sent", "linkedin_connection_accepted", "linkedin_message_sent", "linkedin_message_received", "inmail_sent", "email_sent", "email_received", "lead_added_to_campaign", "lead_replied"] },
  { value: "changes", label: "Changes", actions: ["property_changed", "updated", "merged"] },
  { value: "deals", label: "Deals", actions: ["created", "status_changed"] },
];

type Group = { key: string; events: TimelineEvent[] };

/** Consecutive events with the same actor and action fold into one line with a count. */
export function foldEvents(events: TimelineEvent[]): Group[] {
  const groups: Group[] = [];
  for (const e of events) {
    const last = groups[groups.length - 1];
    const prev = last?.events[0];
    if (last && prev && prev.action === e.action && prev.actor_type === e.actor_type && prev.actor_id === e.actor_id && dayKey(prev.occurred_at) === dayKey(e.occurred_at)) last.events.push(e);
    else groups.push({ key: e.id, events: [e] });
  }
  return groups;
}

const dayKey = (iso: string) => new Date(iso).toDateString();
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

interface Props {
  events: TimelineEvent[];
  defs: PropertyDefinition[];
  memberName: (id: string) => string;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}

export function Timeline({ events, defs, memberName, hasMore, loadingMore, onLoadMore }: Props) {
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const actions = FILTERS.find((f) => f.value === filter)?.actions ?? null;
  const days = useMemo(() => {
    const shown = actions ? events.filter((e) => actions.includes(e.action)) : events;
    const byDay = new Map<string, TimelineEvent[]>();
    for (const e of shown) {
      const k = dayKey(e.occurred_at);
      byDay.set(k, [...(byDay.get(k) ?? []), e]);
    }
    return [...byDay.values()].map((list) => ({ heading: dayHeading(list[0]!.occurred_at), groups: foldEvents(list) }));
  }, [events, actions]);

  const who = (e: TimelineEvent) => (e.actor_type === "user" && e.actor_id ? memberName(e.actor_id) : e.actor_type === "contact" ? "They" : e.actor_type === "agent" ? "Agent" : "Campaign");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-muted-foreground">Timeline</h2>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="Filter the timeline"><SelectValue /></SelectTrigger>
          <SelectContent>{FILTERS.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>

      {days.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {events.length === 0 ? "Nothing has happened yet. Campaign steps and edits will show up here." : "No activity of this kind."}
        </p>
      ) : (
        days.map((day) => (
          <section key={day.heading} className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{day.heading}</h3>
            <ol className="space-y-1">
              {day.groups.map((g) => {
                const first = g.events[0]!;
                const Icon = ICONS[first.action] ?? Circle;
                const folded = g.events.length > 1;
                const expanded = !!open[g.key];
                const text = describeEvent(first, defs, memberName);
                return (
                  <li key={g.key} className="rounded-lg border bg-card">
                    <div className="flex items-start gap-3 p-3">
                      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Icon className="size-3.5" /></span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          <span className="font-medium">{text.title}</span>
                          {folded && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">x{g.events.length}</span>}
                        </p>
                        {text.detail && !folded && <p className="truncate text-xs text-muted-foreground">{text.detail}</p>}
                        {!folded && first.action === "note_added" && (first.payload as any)?.kind === "meeting_note" && typeof (first.payload as any)?.href === "string" && (
                          <Link to={(first.payload as any).href} className="text-xs font-medium text-primary underline-offset-2 hover:underline">Open the call notes</Link>
                        )}
                        <p className="text-xs text-muted-foreground">{who(first)} at {clock(first.occurred_at)}</p>
                      </div>
                      {folded && (
                        <Button variant="ghost" size="icon" className="size-7" aria-expanded={expanded} aria-label={expanded ? "Hide the repeated events" : "Show the repeated events"} onClick={() => setOpen((o) => ({ ...o, [g.key]: !expanded }))}>
                          {expanded ? <ChevronDown /> : <ChevronRight />}
                        </Button>
                      )}
                    </div>
                    {folded && expanded && (
                      <ul className={cn("space-y-1 border-t px-3 py-2 pl-[3.75rem]")}>
                        {g.events.map((e) => {
                          const t = describeEvent(e, defs, memberName);
                          return (
                            <li key={e.id} className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                              <span className="min-w-0 truncate">{t.detail ?? t.title}</span>
                              <span className="shrink-0 tabular-nums">{clock(e.occurred_at)}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        ))
      )}

      {hasMore && (
        <div className="text-center">
          <Button variant="ghost" size="sm" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? <><Loader2 className="animate-spin" /> Loading</> : "Show earlier activity"}
          </Button>
        </div>
      )}
    </div>
  );
}
