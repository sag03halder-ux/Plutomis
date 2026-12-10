"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRightIcon, LibraryIcon, Loader2Icon, PlusIcon, SparklesIcon, WorkflowIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CountChip, EmptyState, StatusBadge, Tag } from "@/components/ds";
import { useCreatePlaybook, usePlaybookList, useSetStatus } from "@/hooks/usePlaybooks";
import { playbooksErrorMessage, type Playbook } from "@/lib/api/playbooks-api";
import { relTime } from "./format";
import { STATUS_TONE } from "./PlaybookEditor";

function NewDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const create = useCreatePlaybook();
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>New playbook</DialogTitle><DialogDescription>A playbook starts as a draft with no rules. You add the rules, try it out, and switch it on.</DialogDescription></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate({ name: name.trim(), description: desc.trim() || null }, { onSuccess: (r) => { onOpenChange(false); setName(""); setDesc(""); onCreated(r.playbook.id); } }); }}>
          <div className="space-y-1.5"><Label htmlFor="new-pb-name" className="text-xs">Name</Label><Input id="new-pb-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="After a booked meeting" autoFocus /></div>
          <div className="space-y-1.5"><Label htmlFor="new-pb-desc" className="text-xs">What is it for? (optional)</Label><Textarea id="new-pb-desc" rows={2} value={desc} maxLength={600} onChange={(e) => setDesc(e.target.value)} /></div>
          {create.isError && <p className="text-sm text-danger-fg" role="alert">{playbooksErrorMessage(create.error)}</p>}
          <DialogFooter><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={!name.trim() || create.isPending}>{create.isPending && <Loader2Icon className="animate-spin" />} Create</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Row({ pb, canEdit, onOpen }: { pb: Playbook; canEdit: boolean; onOpen: (id: string) => void }) {
  const status = useSetStatus(pb.id);
  const st = STATUS_TONE[pb.status];
  const blocked = pb.needs_review > 0;
  return (
    <li className="grid items-center gap-x-4 gap-y-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_5rem_7rem_8rem_auto]" data-testid="playbook-row">
      <button type="button" onClick={() => onOpen(pb.id)} className="group min-w-0 text-left">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-semibold group-hover:underline">{pb.name}</span>
          <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
          {pb.ai_created && <Tag><SparklesIcon aria-hidden className="size-3" /> AI-created</Tag>}
          {pb.source === "sop" && <Tag>From your SOPs</Tag>}
          {pb.source === "template" && <Tag>Library</Tag>}
          {blocked && <StatusBadge tone="warning">{pb.needs_review} to review</StatusBadge>}
          {pb.sop_changed && <StatusBadge tone="warning">SOP changed</StatusBadge>}
        </span>
        {pb.description && <span className="mt-0.5 line-clamp-1 block text-xs text-muted-foreground">{pb.description}</span>}
      </button>
      <p className="text-sm text-muted-foreground md:text-right"><span className="md:hidden">Rules: </span>{pb.rule_count}<span className="hidden md:inline"> rule{pb.rule_count === 1 ? "" : "s"}</span></p>
      <p className="text-sm text-muted-foreground"><span className="md:hidden">Last ran: </span>{relTime(pb.last_triggered_at)}</p>
      <p className="text-sm">{pb.waiting > 0 ? <Link className="inline-flex items-center gap-1.5 text-primary underline-offset-2 hover:underline" to="/settings?tab=playbooks&view=inbox"><CountChip>{pb.waiting}</CountChip> waiting</Link> : <span className="text-muted-foreground">Nothing waiting</span>}</p>
      <div className="flex items-center justify-between gap-3 md:justify-end">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch checked={pb.status === "on"} disabled={!canEdit || status.isPending || (pb.status !== "on" && blocked)} onCheckedChange={(v) => status.mutate({ status: v ? "on" : "off", revision: pb.revision })} aria-label={`${pb.name} is ${pb.status === "on" ? "on" : "off"}`} title={blocked ? "Review the rules first" : undefined} />
          <span className="md:sr-only">{pb.status === "on" ? "On" : "Off"}</span>
        </label>
        <Button variant="ghost" size="icon" className="size-8" onClick={() => onOpen(pb.id)} aria-label={`Open ${pb.name}`}><ChevronRightIcon className="size-4" /></Button>
      </div>
    </li>
  );
}

export function PlaybookList({ canEdit, onOpen, onLibrary, onCompile }: { canEdit: boolean; onOpen: (id: string) => void; onLibrary: () => void; onCompile: () => void }) {
  const q = usePlaybookList();
  const [creating, setCreating] = useState(false);
  if (q.isPending) return <div className="space-y-2" aria-busy><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>;
  if (q.isError) return <EmptyState variant="error" title="Your playbooks could not be loaded" description="Nothing was changed." action={{ label: "Try again", onClick: () => void q.refetch() }} />;
  const list = q.data.playbooks;
  return (
    <div className="space-y-4">
      {list.length === 0 ? (
        <EmptyState icon={WorkflowIcon} title="No playbooks yet" description="A playbook says what should happen next when something happens: a meeting is booked, nobody shows up, a deal goes quiet. It proposes tasks, drafts and CRM changes for you to approve. It never sends or books on its own.">
          {canEdit ? (
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="sm" onClick={onLibrary}><LibraryIcon /> Start from the library</Button>
              <Button size="sm" variant="outline" onClick={onCompile}><SparklesIcon /> Compile from my SOPs</Button>
              <Button size="sm" variant="outline" onClick={() => setCreating(true)}><PlusIcon /> Write one</Button>
            </div>
          ) : <p className="text-sm text-muted-foreground">Ask an admin or owner to set one up.</p>}
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto text-sm text-muted-foreground">{list.filter((p) => p.status === "on").length} on, {list.length} in total</p>
            {canEdit && <Button size="sm" onClick={() => setCreating(true)} data-testid="new-playbook"><PlusIcon /> New playbook</Button>}
          </div>
          <div className="overflow-hidden rounded-lg border">
            <div className="hidden grid-cols-[minmax(0,1fr)_5rem_7rem_8rem_auto] gap-x-4 bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground md:grid">
              <span>Playbook</span><span className="text-right">Rules</span><span>Last triggered</span><span>Waiting for you</span><span className="w-[4.5rem] text-right">On</span>
            </div>
            <ul className="divide-y" data-testid="playbook-list">{list.map((p) => <Row key={p.id} pb={p} canEdit={canEdit} onOpen={onOpen} />)}</ul>
          </div>
        </>
      )}
      <NewDialog open={creating} onOpenChange={setCreating} onCreated={onOpen} />
    </div>
  );
}
