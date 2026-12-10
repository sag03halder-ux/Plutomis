"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import {
  CheckSquareIcon,
  FileTextIcon,
  ListIcon,
  LinkIcon,
  MailIcon,
  NewspaperIcon,
  PlusIcon,
  UserIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PropertyPopover } from "@/components/tasks/pickers";
import { useAddLink, useRemoveLink } from "@/hooks/useTasks";
import type { EntityRef } from "@/lib/api/tasks-api";
import { LINKABLE_TYPES } from "@/lib/tasks";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  lead: UserIcon,
  user: UserIcon,
  lead_sheet: ListIcon,
  campaign: MailIcon,
  post: NewspaperIcon,
  proposal: FileTextIcon,
  task: CheckSquareIcon,
};

const chipClass = "inline-flex max-w-full items-center gap-1.5 rounded-full border bg-muted/40 py-1 pl-2.5 pr-1.5 text-xs";

function LinkChip({ link, onRemove, removing }: { link: EntityRef; onRemove: () => void; removing: boolean }) {
  const Icon = ICONS[link.type] ?? LinkIcon;
  const label = (
    <>
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{link.label}</span>
    </>
  );
  const internal = link.href?.startsWith("/");
  return (
    <span className={cn(chipClass, removing && "opacity-50")}>
      {link.href ? (
        internal ? (
          <Link to={link.href} className="inline-flex min-w-0 items-center gap-1.5 hover:underline">
            {label}
          </Link>
        ) : (
          <a href={link.href} className="inline-flex min-w-0 items-center gap-1.5 hover:underline">
            {label}
          </a>
        )
      ) : (
        <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">{label}</span>
      )}
      <button type="button" onClick={onRemove} disabled={removing} aria-label={`Remove link to ${link.label}`} className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">
        <XIcon className="size-3" />
      </button>
    </span>
  );
}

function AddLinkForm({ taskId, onDone }: { taskId: string; onDone: () => void }) {
  const add = useAddLink(taskId);
  const [type, setType] = useState("lead");
  const [id, setId] = useState("");
  const submit = () => {
    const value = id.trim();
    if (!value) return;
    add.mutate({ type, id: value }, { onSuccess: onDone });
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="space-y-1.5">
        <Label className="text-xs">Record type</Label>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LINKABLE_TYPES.map((t) => (
              <SelectItem key={t.value} value={t.value}>
                {t.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="link-id" className="text-xs">
          Record id
        </Label>
        <Input id="link-id" value={id} onChange={(e) => setId(e.target.value)} placeholder="Paste the record id" className="h-8" autoComplete="off" />
      </div>
      <Button type="submit" size="sm" className="w-full" disabled={!id.trim() || add.isPending}>
        {add.isPending ? "Linking..." : "Link record"}
      </Button>
    </form>
  );
}

export function TaskLinks({ taskId, links }: { taskId: string; links: EntityRef[] }) {
  const remove = useRemoveLink(taskId);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {links.map((l) => (
        <LinkChip
          key={`${l.type}/${l.id}`}
          link={l}
          removing={remove.isPending && remove.variables?.id === l.id && remove.variables?.type === l.type}
          onRemove={() => remove.mutate({ type: l.type, id: l.id })}
        />
      ))}
      {links.length === 0 && <span className="text-sm text-muted-foreground">No linked records.</span>}
      <PropertyPopover
        className="w-64 p-3"
        trigger={
          <Button variant="outline" size="sm" className="h-7 gap-1 px-2.5 text-xs font-normal rounded-full">
            <PlusIcon className="size-3.5" />
            Link record
          </Button>
        }
      >
        {(close) => <AddLinkForm taskId={taskId} onDone={close} />}
      </PropertyPopover>
    </div>
  );
}
