"use client";

/**
 * Memory: what the agent remembers for your team and for you. List, search, edit, pin and archive; an owner or
 * admin decides whether members may add team memories; export and erase for compliance.
 * Reached from the sidebar (Agent) and from the "Using memory" chips under an agent answer (/memory?open=<id>).
 */

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, Brain, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { MemoryEditDialog, type MemoryDraft } from "@/components/memory/MemoryEditDialog";
import { MemoryItem } from "@/components/memory/MemoryItem";
import { MemoryPrivacy } from "@/components/memory/MemoryPrivacy";
import { KIND_LABEL, TABS, downloadJson, requestFor, visibleOn, type MemoryTab } from "@/components/memory/memory-model";
import { AgentApiError, memoryApi, type Memory, type MemoryKind } from "@/lib/api/agent-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export default function MemoryPage() {
  const { workspaceId } = useWorkspace();
  const members = useWorkspaceMembers();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();

  const [tab, setTab] = useState<MemoryTab>("all");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<MemoryKind | "any">("any");
  const q = useDebounced(search, 250);

  const [dialog, setDialog] = useState<{ open: boolean; memory: Memory | null }>({ open: false, memory: null });
  const [dialogError, setDialogError] = useState<string | null>(null);

  const request = useMemo(() => requestFor(tab, q, kind), [tab, q, kind]);
  const list = useQuery({
    queryKey: queryKeys.memory.list(workspaceId, request),
    queryFn: () => memoryApi.list(workspaceId!, request),
    enabled: !!workspaceId,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.memory.all(workspaceId) });

  const items = useMemo(() => visibleOn(tab, list.data?.items ?? []), [tab, list.data]);
  const isAdmin = list.data?.role === "owner" || list.data?.role === "admin";
  const canWrite = !!list.data && list.data.role !== "viewer";
  const nameOf = (id: string) => members.data?.find((m) => m.user_id === id)?.name ?? null;

  // Deep link from a "Using memory" chip: open that memory for editing (or just highlight it when it is read only).
  const openId = params.get("open");
  const target = openId ? list.data?.items.find((m) => m.id === openId) ?? null : null;
  useEffect(() => {
    if (!target) return;
    document.getElementById(`memory-${target.id}`)?.scrollIntoView({ block: "center" });
  }, [target]);
  const clearOpen = () => {
    const next = new URLSearchParams(params);
    next.delete("open");
    setParams(next, { replace: true });
  };

  const save = useMutation({
    mutationFn: async (draft: MemoryDraft) => {
      const m = dialog.memory;
      if (m) return memoryApi.update(workspaceId!, m.id, m.version, { title: draft.title, body: draft.body, kind: draft.kind, ...(m.scope === "user" ? { visibility: draft.visibility } : {}) });
      return memoryApi.create(workspaceId!, { scope: draft.scope, kind: draft.kind, title: draft.title, body: draft.body, ...(draft.scope === "user" ? { visibility: draft.visibility } : {}) });
    },
    onSuccess: () => {
      toast.success(dialog.memory ? "Memory updated" : "Memory added");
      setDialog({ open: false, memory: null });
      setDialogError(null);
      void refresh();
    },
    onError: (e: unknown) => {
      if (e instanceof AgentApiError && e.code === "stale") void refresh();
      setDialogError(messageOf(e, "Could not save that memory"));
    },
  });
  const pin = useMutation({
    mutationFn: (m: Memory) => memoryApi.pin(workspaceId!, m.id, !m.pinned),
    onSuccess: () => void refresh(),
    onError: (e: unknown) => toast.error(messageOf(e, "Could not pin that")),
  });
  const archive = useMutation({
    mutationFn: (m: Memory) => memoryApi.archive(workspaceId!, m.id, !m.archived),
    onSuccess: (_r, m) => { toast.success(m.archived ? "Memory restored" : "Memory archived"); void refresh(); },
    onError: (e: unknown) => toast.error(messageOf(e, "Could not do that")),
  });
  const toggleShared = useMutation({
    mutationFn: (allowed: boolean) => memoryApi.setSharedAllowed(workspaceId!, allowed),
    onSuccess: () => void refresh(),
    onError: (e: unknown) => toast.error(messageOf(e, "Could not change that setting")),
  });
  const exportData = useMutation({
    mutationFn: (mode: "mine" | "workspace") => memoryApi.export(workspaceId!, mode),
    onSuccess: (data, mode) => { downloadJson(`memories-${mode}-${new Date().toISOString().slice(0, 10)}.json`, data); toast.success(`Exported ${data.count} ${data.count === 1 ? "memory" : "memories"}`); },
    onError: (e: unknown) => toast.error(messageOf(e, "Could not export")),
  });
  const erase = useMutation({
    mutationFn: (v: { mode: "mine" | "workspace"; confirm?: string }) => memoryApi.erase(workspaceId!, v.mode, v.confirm),
    onSuccess: (r) => { toast.success(`Erased ${r.removed} ${r.removed === 1 ? "memory" : "memories"}`); void refresh(); },
    onError: (e: unknown) => toast.error(messageOf(e, "Could not erase")),
  });

  const openDialog = (memory: Memory | null) => { setDialogError(null); setDialog({ open: true, memory }); };
  useEffect(() => {
    if (target?.can_edit && !dialog.open) { setDialogError(null); setDialog({ open: true, memory: target }); }
    // only when the deep link first resolves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.id]);

  const filtering = q.trim() !== "" || kind !== "any";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Memory</h1>
          <p className="text-sm text-muted-foreground">What Pluto remembers for your team and for you. It uses these notes when they fit the task and tells you which one it used.</p>
        </div>
        {canWrite && <Button onClick={() => openDialog(null)}><Plus /> Add memory</Button>}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Which memories" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 sm:pb-0">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              onClick={() => setTab(t.value)}
              className={cn("shrink-0 rounded-full px-3.5 py-1.5 text-sm transition-colors", tab === t.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search memories" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search memories" className="pl-8" />
          </div>
          <Select value={kind} onValueChange={(v) => setKind(v as MemoryKind | "any")}>
            <SelectTrigger aria-label="Filter by kind" className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="any">All kinds</SelectItem>
              {(Object.keys(KIND_LABEL) as MemoryKind[]).map((k) => <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {list.isLoading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading memories">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 w-full rounded-lg" />)}
        </div>
      ) : list.isError ? (
        <Empty className="rounded-xl border border-dashed py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon"><AlertCircle /></EmptyMedia>
            <EmptyTitle>Could not load memories</EmptyTitle>
            <EmptyDescription>{messageOf(list.error, "Something went wrong.")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent><Button variant="outline" onClick={() => list.refetch()}>Try again</Button></EmptyContent>
        </Empty>
      ) : items.length === 0 ? (
        <Empty className="rounded-xl border border-dashed py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon"><Brain /></EmptyMedia>
            <EmptyTitle>{filtering ? "Nothing matches" : tab === "archived" ? "Nothing archived" : "Nothing remembered yet"}</EmptyTitle>
            <EmptyDescription>
              {filtering ? "Try other words or another kind." : tab === "archived" ? "Archived memories show up here and can be restored." : "Tell Pluto to remember something, for example \"remember that we never discount more than 10 percent\", or add a note yourself."}
            </EmptyDescription>
          </EmptyHeader>
          {canWrite && !filtering && tab !== "archived" && <EmptyContent><Button onClick={() => openDialog(null)}><Plus /> Add memory</Button></EmptyContent>}
        </Empty>
      ) : (
        <ul className="space-y-3" aria-label="Memories">
          {items.map((m) => (
            <MemoryItem
              key={m.id}
              memory={m}
              author={m.source === "agent" ? "Confirmed by " + (nameOf(m.created_by) ?? "a teammate") : nameOf(m.created_by)}
              highlighted={m.id === openId}
              actions={{ edit: openDialog, pin: (x) => pin.mutate(x), archive: (x) => archive.mutate(x) }}
            />
          ))}
        </ul>
      )}
      {list.data && list.data.total > items.length && !list.isLoading && <p className="text-center text-xs text-muted-foreground">Showing {items.length} of {list.data.total}. Search to narrow it down.</p>}

      {list.data && (
        <MemoryPrivacy
          isAdmin={isAdmin}
          sharedAllowed={list.data.settings.members_can_add_shared}
          onToggleShared={(v) => toggleShared.mutate(v)}
          togglePending={toggleShared.isPending}
          onExport={(mode) => exportData.mutate(mode)}
          onErase={(mode, confirm) => erase.mutate({ mode, confirm })}
        />
      )}

      <MemoryEditDialog
        open={dialog.open}
        onOpenChange={(open) => { if (!open) { setDialog({ open: false, memory: null }); setDialogError(null); if (openId) clearOpen(); } }}
        memory={dialog.memory}
        canAddShared={list.data?.can_add_shared ?? false}
        pending={save.isPending}
        error={dialogError}
        onSave={(d) => save.mutate(d)}
      />
    </div>
  );
}
