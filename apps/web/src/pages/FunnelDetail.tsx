"use client";

/**
 * One saved funnel: /funnels/:id. The header holds what a person does with it (edit, duplicate, share, archive, export, versions,
 * show it on the Dashboard); the body is the funnel run (SavedFunnelView). /funnels/:id?v=2 shows saved version 2 as it was.
 * A funnel that is missing, belongs to another workspace or is someone else's private funnel is the same "not found".
 */
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Archive, Copy, Download, History, LayoutDashboard, MoreHorizontal, Pencil, Share2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useListOptions, usePipelines, useTags, useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { SavedFunnelView } from "@/components/funnel/SavedFunnelView";
import { fileNameOf } from "@/components/funnel/FunnelLibrary";
import { ApiError } from "@/lib/api/http";
import { savedFunnelsApi, type SavedFunnel } from "@/lib/api/saved-funnels-api";
import { describeRule, emptyLookups, periodText, saveBlob, stepName, visibilityLabel, type Lookups } from "@/lib/saved-funnel";
import { queryKeys } from "@/lib/query";
import { useMemo } from "react";

function Versions({ funnel, current }: { funnel: SavedFunnel; current?: number }) {
  const { workspaceId } = useWorkspace();
  const members = useWorkspaceMembers();
  const q = useQuery({ queryKey: queryKeys.funnel.saved(workspaceId, { versions: funnel.id, v: funnel.version }), queryFn: ({ signal }) => savedFunnelsApi.versions(funnel.id, signal), enabled: !!workspaceId });
  const who = (id: string) => members.data?.find((m) => m.user_id === id)?.name ?? "A teammate";
  return (
    <Sheet>
      <SheetTrigger asChild><Button variant="outline" size="sm"><History /> Version {funnel.version}</Button></SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Versions</SheetTitle>
          <SheetDescription>Every save is a new version. Old versions never change. Open one to see the funnel as it was.</SheetDescription>
        </SheetHeader>
        <div className="mt-4">
          {q.isPending ? <Skeleton className="h-24 w-full" /> : q.isError ? (
            <p className="text-sm text-destructive" role="alert">Could not load the versions. <button className="underline" onClick={() => q.refetch()}>Retry</button></p>
          ) : (
            <ol className="space-y-2">
              {q.data.map((v) => (
                <li key={v.version} className="rounded-lg border px-3 py-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">Version {v.version}{v.version === funnel.version ? " (current)" : ""}</span>
                    <Link className="text-xs underline underline-offset-2" to={v.version === funnel.version ? `/funnels/${funnel.id}` : `/funnels/${funnel.id}?v=${v.version}`}>{current === v.version ? "Showing" : "Open"}</Link>
                  </div>
                  <p className="text-xs text-muted-foreground">{v.change_note ?? "Saved"} by {who(v.created_by)}{v.created_at ? `, ${new Date(v.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}</p>
                  <p className="truncate text-xs text-muted-foreground">{v.name}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Steps({ funnel, lookups }: { funnel: SavedFunnel; lookups: Lookups }) {
  return (
    <ol className="flex flex-wrap gap-2" aria-label="Steps of this funnel">
      {funnel.definition.steps.map((s, i) => (
        <li key={i} className="rounded-lg border bg-card px-3 py-2 text-xs">
          <p className="font-medium"><span className="mr-1.5 text-muted-foreground tabular-nums">{i + 1}</span>{stepName(s, i)}</p>
          {s.rules.length > 0 && (
            <p className="mt-0.5 max-w-xs text-muted-foreground">{s.rules.map((r) => describeRule(r, lookups)).join(s.match === "any" ? "; or " : "; ")}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

export default function FunnelDetailPage() {
  const { id = "" } = useParams();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const { isAdmin, canWrite } = useWorkspaceRole();
  const rawV = Number(sp.get("v"));
  const version = Number.isInteger(rawV) && rawV >= 1 ? rawV : undefined;
  const q = useQuery<SavedFunnel>({ queryKey: queryKeys.funnel.savedOne(workspaceId, id), queryFn: ({ signal }) => savedFunnelsApi.get(id, signal), enabled: !!workspaceId && !!id, retry: false });
  const widget = useQuery({ queryKey: queryKeys.funnel.saved(workspaceId, { widget: true }), queryFn: ({ signal }) => savedFunnelsApi.widget(signal), enabled: !!workspaceId });
  const options = useListOptions();
  const tags = useTags();
  const pipelines = usePipelines();
  const lookups = useMemo(() => {
    const l = emptyLookups();
    for (const c of options.data?.campaigns ?? []) l.campaigns.set(c.id, c.name);
    for (const s of options.data?.lists ?? []) l.lead_sheets.set(s.id, s.name);
    for (const t of tags.data ?? []) l.tags.set(t.id, t.name);
    for (const p of pipelines.data ?? []) for (const st of p.stages) l.deal_stages.set(st.id, `${p.name}: ${st.name}`);
    return l;
  }, [options.data, tags.data, pipelines.data]);
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.funnel.all(workspaceId) });
  const f = q.data;
  const act = <T,>(fn: () => Promise<T>, ok: string, then?: (r: T) => void) => async () => {
    try { const r = await fn(); refresh(); toast.success(ok); then?.(r); } catch (e) { toast.error("That did not work", { description: (e as Error).message }); }
  };
  const share = useMutation({
    mutationFn: () => savedFunnelsApi.update(f!.id, { version: f!.version, visibility: f!.visibility === "workspace" ? "private" : "workspace" }),
    onSuccess: (r) => { refresh(); toast.success(r.visibility === "workspace" ? "Shared with the workspace" : "Made private again"); },
    onError: (e) => toast.error("Could not change sharing", { description: (e as Error).message }),
  });
  const onDashboard = widget.data?.widget_funnel_id === id;
  const setWidget = useMutation({
    mutationFn: () => savedFunnelsApi.setWidget(onDashboard ? null : id),
    onSuccess: () => { refresh(); toast.success(onDashboard ? "The Dashboard shows the Outreach funnel again" : "The Dashboard now shows this funnel"); },
    onError: (e) => toast.error("Could not change the Dashboard", { description: (e as Error).message }),
  });

  if (q.isPending) return <div className="mx-auto w-full max-w-6xl space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-24 w-full" /></div>;
  if (q.isError || !f) {
    const missing = q.error instanceof ApiError && q.error.status === 404;
    return (
      <div className="mx-auto w-full max-w-6xl">
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon"><ArrowLeft /></EmptyMedia>
            <EmptyTitle>{missing ? "Funnel not found" : "Could not load the funnel"}</EmptyTitle>
            <EmptyDescription>{missing ? "It may have been removed, or it is private to someone else." : (q.error as Error)?.message}</EmptyDescription>
          </EmptyHeader>
          <div className="flex gap-2">
            {!missing && <Button variant="outline" onClick={() => q.refetch()}>Retry</Button>}
            <Button asChild variant="outline"><Link to="/funnels">Back to Funnels</Link></Button>
          </div>
        </Empty>
      </div>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      <div className="space-y-3">
        <Link to={`/funnels?tab=${f.visibility === "workspace" ? "shared" : "mine"}`} className="inline-flex items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="size-3.5" /> Funnels</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">{f.name}</h1>
              <Badge variant={f.visibility === "workspace" ? "secondary" : "outline"} className="font-normal">{visibilityLabel(f.visibility)}</Badge>
              {f.archived && <Badge variant="outline" className="font-normal">Archived</Badge>}
              {onDashboard && <Badge variant="outline" className="font-normal">On the Dashboard</Badge>}
            </div>
            {f.description && <p className="max-w-3xl text-sm text-muted-foreground">{f.description}</p>}
            <p className="text-xs text-muted-foreground">Opens with {periodText(f.definition.period)}, {f.definition.steps.length} steps.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Versions funnel={f} current={version} />
            {f.can_edit && !f.archived && <Button asChild size="sm"><Link to={`/funnels/${f.id}/edit`}><Pencil /> Edit</Link></Button>}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="icon" className="size-9" aria-label="More actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!canWrite} onSelect={act(() => savedFunnelsApi.duplicate(f.id), "Copied as a private funnel", (c) => navigate(`/funnels/${c.id}`))}><Copy /> Duplicate</DropdownMenuItem>
                <DropdownMenuItem onSelect={act(async () => { const file = await savedFunnelsApi.exportFile(f.id); saveBlob(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }), fileNameOf(f.name)); }, "Exported")}><Download /> Export JSON</DropdownMenuItem>
                {f.can_share && !f.archived && <DropdownMenuItem disabled={share.isPending} onSelect={() => share.mutate()}><Share2 /> {f.visibility === "workspace" ? "Make private" : "Share with the workspace"}</DropdownMenuItem>}
                {isAdmin && f.visibility === "workspace" && !f.archived && <DropdownMenuItem disabled={setWidget.isPending} onSelect={() => setWidget.mutate()}><LayoutDashboard /> {onDashboard ? "Stop showing on the Dashboard" : "Show on the Dashboard"}</DropdownMenuItem>}
                {f.can_edit && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={act(() => (f.archived ? savedFunnelsApi.restore(f.id) : savedFunnelsApi.archive(f.id)), f.archived ? "Funnel restored" : "Funnel archived")}>{f.archived ? <><Undo2 /> Restore</> : <><Archive /> Archive</>}</DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <Steps funnel={f} lookups={lookups} />
      </div>
      <SavedFunnelView funnel={f} version={version} />
    </div>
  );
}
