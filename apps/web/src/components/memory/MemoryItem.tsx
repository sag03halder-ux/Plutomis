"use client";

import { Archive, ArchiveRestore, Bot, Lock, MoreHorizontal, Pencil, Pin, PinOff, UserRound, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Memory } from "@/lib/api/agent-api";
import { KIND_LABEL, SCOPE_LABEL, SOURCE_LABEL, lastUsed, whoCanSee } from "@/components/memory/memory-model";
import { cn } from "@/lib/utils";

export interface MemoryActions {
  edit: (m: Memory) => void;
  pin: (m: Memory) => void;
  archive: (m: Memory) => void;
}

export function MemoryItem({ memory: m, author, highlighted, actions }: { memory: Memory; author: string | null; highlighted: boolean; actions: MemoryActions }) {
  const ScopeIcon = m.scope === "workspace" ? Users : m.visibility === "private" ? Lock : UserRound;
  return (
    <li
      id={`memory-${m.id}`}
      className={cn("group rounded-lg border bg-card p-4 transition-shadow", m.archived && "opacity-70", highlighted && "ring-2 ring-primary")}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {m.pinned && <Pin className="size-3.5 shrink-0 text-primary" aria-label="Pinned" />}
            <h3 className="min-w-0 break-words text-sm font-medium [overflow-wrap:anywhere]">{m.title}</h3>
            <Badge variant="secondary" className="font-normal">{KIND_LABEL[m.kind]}</Badge>
            <Badge variant="outline" className="gap-1 font-normal" title={whoCanSee(m)}><ScopeIcon className="size-3" />{SCOPE_LABEL[m.scope]}{m.scope === "user" && m.visibility === "team" ? ", shared" : ""}</Badge>
            {m.source === "agent" && <Badge variant="outline" className="gap-1 font-normal" title={SOURCE_LABEL.agent}><Bot className="size-3" />Agent</Badge>}
          </div>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{m.body}</p>
          <p className="text-xs text-muted-foreground">
            {author ? `${author}, ` : ""}updated {new Date(m.updated_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}. {lastUsed(m)}.
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label={`Actions for ${m.title}`}><MoreHorizontal /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {m.can_edit && <DropdownMenuItem onSelect={() => actions.edit(m)}><Pencil /> Edit</DropdownMenuItem>}
            {m.can_pin && !m.archived && <DropdownMenuItem onSelect={() => actions.pin(m)}>{m.pinned ? <><PinOff /> Unpin</> : <><Pin /> Pin</>}</DropdownMenuItem>}
            {m.can_edit && <DropdownMenuSeparator />}
            {m.can_edit && <DropdownMenuItem onSelect={() => actions.archive(m)}>{m.archived ? <><ArchiveRestore /> Restore</> : <><Archive /> Archive</>}</DropdownMenuItem>}
            {!m.can_edit && <DropdownMenuItem disabled>You can read this one</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}
