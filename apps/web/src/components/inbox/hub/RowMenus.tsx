"use client";

import { useState } from "react";
import { CheckIcon, ClockIcon, UserPlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { snoozePresets } from "@/lib/inbox-ui";
import { cn } from "@/lib/utils";

const triggerClass = "flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** Snooze: a few presets and a date and time. Nothing is sent; the conversation only comes back to Needs reply later. */
export function SnoozeMenuButton({ onSnooze, snoozed, compact, children, label = "Snooze", big }: { onSnooze: (at: Date | null) => void; snoozed?: boolean; compact?: boolean; children?: React.ReactNode; label?: string; big?: boolean }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const presets = snoozePresets();
  const pick = (at: Date | null) => { setOpen(false); onSnooze(at); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            {compact ? (
              <button type="button" aria-label={label} className={triggerClass}>{children ?? <ClockIcon className="size-3.5" />}</button>
            ) : (
              <Button type="button" variant={big ? "outline" : "ghost"} size="sm" className={cn("gap-1.5 px-2.5", big ? "h-11 w-full" : "h-8")}><ClockIcon className="size-4" />{label}</Button>
            )}
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{label} (S)</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-60 p-1.5" onClick={(e) => e.stopPropagation()}>
        <div className="px-2 py-1 text-xs font-medium text-muted-foreground">Come back to Needs reply</div>
        {presets.map((p) => (
          <button key={p.id} type="button" className="flex w-full items-center rounded px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none" onClick={() => pick(p.at)}>
            {p.label}
          </button>
        ))}
        <div className="mt-1 flex items-center gap-1.5 border-t px-1.5 pt-2">
          <Input type="datetime-local" aria-label="Snooze until" value={custom} onChange={(e) => setCustom(e.target.value)} className="h-8 text-xs" />
          <Button type="button" size="sm" className="h-8" disabled={!custom || new Date(custom).getTime() <= Date.now()} onClick={() => pick(new Date(custom))}>Set</Button>
        </div>
        {snoozed && (
          <button type="button" className="mt-1 flex w-full items-center rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent" onClick={() => pick(null)}>Remove the snooze</button>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Assign to a workspace member (shared by the whole workspace) or unassign. */
export function AssignMenu({ current, onAssign, compact, label = "Assign" }: { current: string | null; onAssign: (userId: string | null) => void; compact?: boolean; label?: string }) {
  const members = useWorkspaceMembers();
  const list = members.data ?? [];
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            {compact ? (
              <button type="button" aria-label={label} className={triggerClass}><UserPlusIcon className="size-3.5" /></button>
            ) : (
              <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5"><UserPlusIcon className="size-4" />{label}</Button>
            )}
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{label} (A)</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuLabel className="text-xs text-muted-foreground">Assign to</DropdownMenuLabel>
        {list.length === 0 && <div className="px-2 py-1.5 text-xs text-muted-foreground">No other members yet</div>}
        {list.map((m) => (
          <DropdownMenuItem key={m.user_id} onSelect={() => onAssign(m.user_id)} className="gap-2">
            <PersonAvatar name={m.name} src={m.avatar_url} className="size-5" />
            <span className="truncate">{m.name}</span>
            {current === m.user_id && <CheckIcon className="ml-auto size-3.5" />}
          </DropdownMenuItem>
        ))}
        {current && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onAssign(null)} className={cn("text-muted-foreground")}>Unassign</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
