"use client";

import { ArrowRightLeft, Linkedin, Loader2, Mail, MoreHorizontal, RefreshCw, Settings2, Trash2, KeyRound } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusBadge, Tag, initialsOf } from "@/components/ds";
import { toneSolid } from "@/components/ds/tone";
import { cn } from "@/lib/utils";
import type { AccountView, Chip } from "./account-view";
import type { Meter } from "./types";

/** Handlers shared by the card and the table row. `view.id` is our id; `view.apiKey` is what refresh and delete take. */
export interface AccountActions {
  onSettings: (view: AccountView) => void;
  onRefresh: (view: AccountView) => void;
  onReconnect: (view: AccountView) => void;
  onDelete: (view: AccountView) => void;
  /** Move a LinkedIn account to another workspace you own (opens a dialog that shows what moves first). */
  onMove?: (view: AccountView) => void;
}

export function StatusPill({ view }: { view: AccountView }) {
  return (
    <span title={view.status.hint} className="inline-flex">
      <StatusBadge tone={view.status.tone}>{view.status.label}</StatusBadge>
      <span className="sr-only">. {view.status.hint}</span>
    </span>
  );
}

/** A picture or initials for LinkedIn with a small LinkedIn badge, a mailbox tile for email. */
export function AccountAvatar({ view, className }: { view: AccountView; className?: string }) {
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      {view.provider === "linkedin" ? (
        <Avatar className="size-11 border">
          {view.avatarUrl ? <AvatarImage src={view.avatarUrl} alt="" /> : null}
          <AvatarFallback className="bg-muted text-sm font-medium text-muted-foreground">{initialsOf(view.name)}</AvatarFallback>
        </Avatar>
      ) : (
        <span aria-hidden className="grid size-11 place-items-center rounded-full border bg-muted text-muted-foreground">
          <Mail className="size-5" />
        </span>
      )}
      <span aria-hidden className="absolute -bottom-0.5 -right-0.5 grid size-[18px] place-items-center rounded-full border-2 border-card bg-info text-white">
        {view.provider === "linkedin" ? <Linkedin className="size-2.5" /> : <Mail className="size-2.5" />}
      </span>
    </span>
  );
}

export function ChipRow({ chips }: { chips: Chip[] }) {
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Details">
      {chips.map((c) => (
        <li key={c.key}>
          {c.tone === "neutral" ? (
            <span title={c.title}><Tag>{c.label}</Tag></span>
          ) : (
            <StatusBadge tone={c.tone} className="h-5 font-normal" dot={false}>
              <span title={c.title}>{c.label}</span>
            </StatusBadge>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A thin bar against a limit, with the numbers beside it. Only rendered when there is a real number used. */
export function MeterBar({ meter }: { meter: Meter }) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{meter.label}</span>
        <span className="font-medium tabular-nums text-foreground">{meter.text}</span>
      </div>
      <div
        role="meter"
        aria-label={meter.label}
        aria-valuemin={0}
        aria-valuemax={meter.limit}
        aria-valuenow={Math.min(meter.used, meter.limit)}
        aria-valuetext={meter.text}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className={cn("h-full rounded-full transition-[width] motion-reduce:transition-none", toneSolid[meter.tone])} style={{ width: `${meter.percent}%` }} />
      </div>
    </div>
  );
}

/** Opening this menu changes nothing. Each item acts only when it is chosen. */
export function AccountMenu({ view, actions, refreshing }: { view: AccountView; actions: AccountActions; refreshing: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-9 shrink-0" aria-label={`More actions for ${view.name}`}>
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={() => actions.onSettings(view)}>
          <Settings2 className="mr-2 size-4" />
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem disabled={refreshing} onSelect={() => actions.onRefresh(view)}>
          <RefreshCw className={cn("mr-2 size-4", refreshing && "animate-spin")} />
          {view.provider === "email" ? "Check connection" : "Refresh from LinkedIn"}
        </DropdownMenuItem>
        {view.canReconnect && (
          <DropdownMenuItem onSelect={() => actions.onReconnect(view)}>
            <KeyRound className="mr-2 size-4" />
            {view.needsFix ? "Sign in again" : "Reconnect or add permissions"}
          </DropdownMenuItem>
        )}
        {view.provider === "linkedin" && actions.onMove && (
          <DropdownMenuItem onSelect={() => actions.onMove?.(view)}>
            <ArrowRightLeft className="mr-2 size-4" />
            Move to another workspace
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => actions.onDelete(view)} className="text-destructive focus:text-destructive">
          <Trash2 className="mr-2 size-4" />
          Disconnect account
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RefreshLabel({ refreshing, provider }: { refreshing: boolean; provider: AccountView["provider"] }) {
  return (
    <>
      {refreshing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
      <span>{refreshing ? "Refreshing" : provider === "email" ? "Check" : "Refresh"}</span>
    </>
  );
}
