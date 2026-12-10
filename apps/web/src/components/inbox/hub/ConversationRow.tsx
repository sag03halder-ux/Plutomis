"use client";

import { memo } from "react";
import { ArchiveIcon, BotIcon, ClockIcon, Linkedin, MailIcon, MailOpenIcon, PinIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { toneSurface } from "@/components/ds/tone";
import { AssignMenu, SnoozeMenuButton } from "@/components/inbox/hub/RowMenus";
import type { InboxItem, InboxView } from "@/lib/api/inbox-api";
import { channelLabel, previewLine, relativeTime, rowChips, waitingFor } from "@/lib/inbox-ui";
import { cn } from "@/lib/utils";

export const ROW_HEIGHT = 80;

const chipClass: Record<string, string> = {
  primary: "bg-primary/10 text-primary",
  hot: toneSurface.danger,
  good: toneSurface.success,
  info: toneSurface.info,
  warn: toneSurface.warning,
  muted: toneSurface.neutral,
};

export interface RowActions {
  onArchive: (item: InboxItem) => void;
  onSnooze: (item: InboxItem, at: Date | null) => void;
  onToggleRead: (item: InboxItem) => void;
  onAssign: (item: InboxItem, userId: string | null) => void;
}

interface Props extends RowActions {
  item: InboxItem;
  selected: boolean;
  checked: boolean;
  anyChecked: boolean;
  view: InboxView;
  canWrite: boolean;
  /** touch and narrow screens: nothing appears on hover, the row only opens */
  compact: boolean;
  onOpen: (item: InboxItem, e: React.MouseEvent) => void;
  onCheck: (item: InboxItem, e: React.MouseEvent | React.KeyboardEvent) => void;
}

function RowImpl({ item, selected, checked, anyChecked, view, canWrite, compact, onOpen, onCheck, onArchive, onSnooze, onToggleRead, onAssign }: Props) {
  const chips = rowChips(item);
  const unread = item.unread;
  const timeText = view === "waiting" ? waitingFor(item.last_message.at) : relativeTime(item.last_message.at);
  const sub = [item.lead.company, item.lead.headline].filter(Boolean).join(" · ") || (item.channel === "email" ? item.subject ?? "" : "");
  const showActions = !compact && canWrite;
  return (
    <div
      role="option"
      aria-selected={selected}
      data-testid="conversation-row"
      data-id={item.id}
      data-unread={unread ? "true" : "false"}
      tabIndex={-1}
      onClick={(e) => onOpen(item, e)}
      className={cn(
        "group relative flex cursor-pointer gap-3 border-b border-border/70 px-3 py-2 outline-none transition-colors",
        "hover:bg-accent/60 focus-visible:bg-accent",
        selected && "bg-primary/[0.06] hover:bg-primary/[0.08]",
        checked && "bg-primary/[0.08]",
      )}
      style={{ height: ROW_HEIGHT }}
    >
      {selected && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-primary" />}

      <div className="relative mt-0.5 size-9 shrink-0">
        {(anyChecked || checked) && !compact ? (
          <div className="flex size-9 items-center justify-center" onClick={(e) => { e.stopPropagation(); onCheck(item, e); }}>
            <Checkbox checked={checked} aria-label={`Select ${item.lead.name}`} />
          </div>
        ) : (
          <>
            <PersonAvatar name={item.lead.name} src={item.lead.avatar_url} className="size-9" />
            {!compact && (
              <div className="absolute inset-0 hidden items-center justify-center rounded-full bg-card/90 group-hover:flex" onClick={(e) => { e.stopPropagation(); onCheck(item, e); }}>
                <Checkbox checked={false} aria-label={`Select ${item.lead.name}`} />
              </div>
            )}
          </>
        )}
        <span
          className="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full border border-card bg-muted text-muted-foreground"
          title={channelLabel(item.channel)}
        >
          {item.channel === "email" ? <MailIcon className="size-2.5" aria-label="Email" /> : <Linkedin className="size-2.5" aria-label="LinkedIn" />}
        </span>
        {unread && <span aria-label="Unread" className="absolute -left-1 top-0 size-2.5 rounded-full border-2 border-card bg-primary" />}
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <div className="flex items-baseline gap-2">
          <span className={cn("truncate text-sm leading-5", unread ? "font-semibold text-foreground" : "font-medium text-foreground/90")}>{item.lead.name}</span>
          {item.pinned && <PinIcon aria-label="Pinned" className="size-3 shrink-0 text-muted-foreground" />}
          {item.assigned_to && (
            <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] font-medium leading-4 text-muted-foreground" title={`Assigned to ${item.assigned_to.name}`}>
              {item.assigned_to.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
            </span>
          )}
          <span className={cn("ml-auto shrink-0 text-[11px] tabular-nums", unread ? "font-medium text-primary" : "text-muted-foreground", showActions && "group-hover:invisible group-focus-within:invisible")}>
            {item.snoozed_until && view === "snoozed" ? `until ${relativeTimeUntil(item.snoozed_until)}` : timeText}
          </span>
        </div>
        {sub && <div className="truncate text-xs leading-4 text-muted-foreground">{sub}</div>}
        <div className="flex items-center gap-1.5">
          <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-5", unread ? "text-foreground/90" : "text-muted-foreground")}>{previewLine(item)}</span>
          {chips.slice(0, 2).map((c) => (
            <Tooltip key={c.id}>
              <TooltipTrigger asChild>
                <span className={cn("inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium", chipClass[c.tone])}>
                  {c.id === "draft" && <BotIcon aria-hidden className="size-2.5" />}
                  {c.text}
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{c.id === "intent" ? item.intent?.reason : c.id === "draft" ? "The bot wrote a reply and waits for you" : c.id === "hot" ? "Marked as a hot lead" : "A meeting is booked"}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>

      {showActions && (
        <div
          className="absolute right-2 top-1.5 hidden items-center gap-0.5 rounded-md border bg-card px-0.5 py-0.5 shadow-sm group-hover:flex group-focus-within:flex"
          onClick={(e) => e.stopPropagation()}
          role="toolbar"
          aria-label={`Actions for ${item.lead.name}`}
        >
          <QuickButton label={item.archived ? "Move out of Done" : "Archive"} onClick={() => onArchive(item)}><ArchiveIcon className="size-3.5" /></QuickButton>
          <SnoozeMenuButton compact onSnooze={(at) => onSnooze(item, at)} snoozed={!!item.snoozed_until}><ClockIcon className="size-3.5" /></SnoozeMenuButton>
          <QuickButton label={unread ? "Mark read" : "Mark unread"} onClick={() => onToggleRead(item)}>{unread ? <MailOpenIcon className="size-3.5" /> : <MailIcon className="size-3.5" />}</QuickButton>
          <AssignMenu compact current={item.assigned_to?.id ?? null} onAssign={(id) => onAssign(item, id)} />
        </div>
      )}
    </div>
  );
}

function relativeTimeUntil(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function QuickButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} onClick={onClick} className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

export const ConversationRow = memo(RowImpl);
