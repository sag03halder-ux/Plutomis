"use client";

/**
 * Picks a record to put on the canvas (a card) or to link inside a note (@).
 * There is no workspace search endpoint yet, so this reads the list endpoints that exist: campaigns, lead sheets,
 * leads (searched on the server), posts (AI drafts and manual) and other canvases, and filters them as you type.
 * What it returns is only (type, id) plus a display hint; the canvas always shows the server's own card.
 */

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ListChecks, Mail, PenLine, Search, Shapes, UserPlus, Users, type LucideIcon } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { leadsApi } from "@/lib/api/leads-api";
import { feedApi } from "@/lib/api/feed-api";
import { listGeneratedPosts } from "@/lib/api/trends-api";
import { listCanvases } from "@/lib/api/canvas-api";
import { filterMembers } from "@/lib/members";
import { cn } from "@/lib/utils";
import type { PickMode, PickedRecord } from "./canvas-context";

interface Item extends PickedRecord {
  group: string;
  icon: LucideIcon;
}

const strip = (s: unknown) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function RecordPicker({
  open,
  mode,
  currentCanvasId,
  onResult,
}: {
  open: boolean;
  mode: PickMode;
  currentCanvasId: string;
  onResult: (rec: PickedRecord | null) => void;
}) {
  const { workspaceId } = useWorkspace();
  const [text, setText] = useState("");
  const debounced = useDebounced(text.trim(), 250);
  const q = text.trim().toLowerCase();
  const enabled = open && !!workspaceId;
  const stale = 60_000;

  useEffect(() => {
    if (open) setText("");
  }, [open]);

  const campaigns = useQuery({
    queryKey: ["canvas-picker", workspaceId, "campaigns"],
    queryFn: async () => (await campaignsApi.list(workspaceId!)).data ?? [],
    enabled,
    staleTime: stale,
  });
  const sheets = useQuery({
    queryKey: ["canvas-picker", workspaceId, "lead-sheets"],
    queryFn: async () => (await leadsApi.listLeadSheets(workspaceId!)).data ?? [],
    enabled,
    staleTime: stale,
  });
  const posts = useQuery({
    queryKey: ["canvas-picker", workspaceId, "posts"],
    queryFn: async () => {
      const [generated, scheduled] = await Promise.all([
        listGeneratedPosts(workspaceId!, { limit: 50 }).catch(() => []),
        feedApi.listScheduledPosts({ workspace_id: workspaceId!, limit: 50 }).catch(() => ({ data: null })),
      ]);
      const seen = new Set<string>();
      const out: { id: string; text: string; status: string }[] = [];
      for (const g of generated as any[]) {
        seen.add(g.id);
        out.push({ id: g.id, text: strip(g.primary_topic || g.content), status: g.status });
      }
      for (const m of ((scheduled as any).data?.posts ?? []) as any[]) if (!seen.has(m.id)) out.push({ id: m.id, text: strip(m.text), status: m.status });
      return out;
    },
    enabled,
    staleTime: stale,
  });
  const canvases = useQuery({
    queryKey: ["canvas-picker", workspaceId, "canvases"],
    queryFn: () => listCanvases(false),
    enabled,
    staleTime: stale,
  });
  const leads = useQuery({
    queryKey: ["canvas-picker", workspaceId, "leads", debounced],
    queryFn: async () => (await leadsApi.listPage({ workspaceId: workspaceId!, search: debounced || undefined, limit: 15, orderBy: "recent" })).data?.leads ?? [],
    enabled,
    staleTime: 30_000,
  });
  const members = useWorkspaceMembers();

  const match = (s: string) => !q || s.toLowerCase().includes(q);

  const groups = useMemo(() => {
    const out: { name: string; items: Item[] }[] = [];
    const add = (name: string, items: Item[]) => items.length > 0 && out.push({ name, items: items.slice(0, 8) });
    add(
      "Campaigns",
      ((campaigns.data ?? []) as any[])
        .filter((c) => match(c.name ?? ""))
        .map((c) => ({ group: "Campaigns", icon: Mail, type: "campaign", id: c.id, label: c.name || "Untitled campaign", status: c.status ?? null })),
    );
    add(
      "Lead sheets",
      ((sheets.data ?? []) as any[])
        .filter((s) => match(s.name ?? ""))
        .map((s) => ({ group: "Lead sheets", icon: ListChecks, type: "lead_sheet", id: s.id, label: s.name || "Lead sheet", status: null })),
    );
    add(
      "Leads",
      ((leads.data ?? []) as any[]).map((l) => ({
        group: "Leads",
        icon: UserPlus,
        type: "lead",
        id: l.id,
        label: l.name || [l.first_name, l.last_name].filter(Boolean).join(" ") || "Lead",
        status: l.status ?? null,
        summary: clip([l.headline, l.current_company].filter(Boolean).join(" at "), 80),
      })),
    );
    add(
      "Posts",
      (posts.data ?? []).filter((p) => match(p.text)).map((p) => ({ group: "Posts", icon: PenLine, type: "post", id: p.id, label: clip(p.text || "Post", 70), status: p.status })),
    );
    add(
      "Canvases",
      (canvases.data ?? [])
        .filter((c) => c.id !== currentCanvasId && match(c.title))
        .map((c) => ({ group: "Canvases", icon: Shapes, type: "canvas", id: c.id, label: c.title, status: null })),
    );
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaigns.data, sheets.data, leads.data, posts.data, canvases.data, q, currentCanvasId]);

  const people = mode === "link" ? filterMembers(members.data ?? [], q).slice(0, 6) : [];
  const loading = campaigns.isLoading || sheets.isLoading || posts.isLoading || canvases.isLoading;
  const nothing = groups.length === 0 && people.length === 0;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onResult(null)}>
      <DialogContent className="overflow-hidden p-0">
        <Command shouldFilter={false} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]]:px-2 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-2.5">
      <DialogTitle className="sr-only">{mode === "card" ? "Add a record to the canvas" : "Link a record"}</DialogTitle>
      <DialogDescription className="sr-only">Search campaigns, lead sheets, leads, posts and canvases.</DialogDescription>
      <CommandInput value={text} onValueChange={setText} placeholder={mode === "card" ? "Search records to add as a card" : "Search records to link"} />
      <CommandList>
        {loading && nothing ? (
          <div className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
            <Search className="size-4 animate-pulse" /> Loading records...
          </div>
        ) : nothing ? (
          <CommandEmpty>No records match "{text.trim()}".</CommandEmpty>
        ) : null}
        {groups.map((g) => (
          <CommandGroup key={g.name} heading={g.name}>
            {g.items.map((it) => (
              <CommandItem key={`${it.type}/${it.id}`} value={`${it.type}/${it.id} ${it.label}`} onSelect={() => onResult({ type: it.type, id: it.id, label: it.label, status: it.status, summary: it.summary })}>
                <it.icon className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{it.label}</span>
                {it.status && <span className="text-xs text-muted-foreground">{it.status.replace(/_/g, " ")}</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        {people.length > 0 && (
          <CommandGroup heading="Members">
            {people.map((m) => (
              <CommandItem key={m.user_id} value={`user/${m.user_id} ${m.name}`} onSelect={() => onResult({ type: "user", id: m.user_id, label: m.name })}>
                <MemberAvatar member={m} className="size-5" />
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <Users className={cn("size-3.5 text-muted-foreground")} />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
