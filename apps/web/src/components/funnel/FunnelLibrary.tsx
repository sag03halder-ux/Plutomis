"use client";

/**
 * The saved funnels of the workspace as a list: "Mine" (the ones you own, private or shared) and "Shared" (everyone's shared funnels).
 * Each row opens the funnel; the menu duplicates, edits, archives or restores, and exports it as a JSON file. "New funnel" starts from
 * a blank funnel or a preset, or imports a file. Empty, loading and error states are explicit; an error is never shown as an empty list.
 */
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Archive, ChevronDown, Copy, Download, FileUp, Filter, MoreHorizontal, Pencil, Plus, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useAuth } from "@/contexts/AuthContext";
import { savedFunnelsApi, type SavedFunnel } from "@/lib/api/saved-funnels-api";
import { MAX_SAVED_FUNNELS, PRESETS, STEP_COUNT_TEXT, periodText, saveBlob, stepName, visibilityLabel } from "@/lib/saved-funnel";
import { queryKeys } from "@/lib/query";

export const fileNameOf = (name: string) => `${name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "funnel"}.json`;

/** The menu that starts a new funnel: blank, a preset, or a file. Used by the page header and by the empty states. */
export function NewFunnelMenu({ variant = "default" }: { variant?: "default" | "outline" }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const input = useRef<HTMLInputElement>(null);
  const importFile = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 100_000) throw new Error("That file is too large to be a funnel");
      return savedFunnelsApi.importFile(JSON.parse(await file.text()));
    },
    onSuccess: (f) => {
      qc.invalidateQueries({ queryKey: queryKeys.funnel.all(workspaceId) });
      toast.success(`Imported "${f.name}" as a private funnel`);
      navigate(`/funnels/${f.id}`);
    },
    onError: (e) => toast.error("Could not import the funnel", { description: e instanceof SyntaxError ? "The file is not valid JSON" : (e as Error).message }),
  });
  return (
    <>
      <input ref={input} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-label="Funnel file to import" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile.mutate(f); e.target.value = ""; }} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant={variant} disabled={!canWrite}><Plus /> New funnel <ChevronDown className="opacity-70" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuItem onSelect={() => navigate("/funnels/new")}>Blank funnel</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Start from</DropdownMenuLabel>
          {PRESETS.map((p) => (
            <DropdownMenuItem key={p.id} onSelect={() => navigate(`/funnels/new?preset=${p.id}`)} className="flex-col items-start gap-0.5">
              <span className="font-medium">{p.name}</span>
              <span className="text-xs text-muted-foreground">{p.description}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => input.current?.click()}><FileUp /> Import a JSON file</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function Row({ f, mine }: { f: SavedFunnel; mine: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const done = () => qc.invalidateQueries({ queryKey: queryKeys.funnel.all(workspaceId) });
  const dup = useMutation({ mutationFn: () => savedFunnelsApi.duplicate(f.id), onSuccess: (c) => { done(); toast.success("Copied as a private funnel"); navigate(`/funnels/${c.id}`); }, onError: (e) => toast.error("Could not copy", { description: (e as Error).message }) });
  const arch = useMutation({ mutationFn: () => (f.archived ? savedFunnelsApi.restore(f.id) : savedFunnelsApi.archive(f.id)), onSuccess: () => { done(); toast.success(f.archived ? "Funnel restored" : "Funnel archived"); }, onError: (e) => toast.error("Could not change the funnel", { description: (e as Error).message }) });
  const exportIt = async () => {
    try {
      const file = await savedFunnelsApi.exportFile(f.id);
      saveBlob(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }), fileNameOf(f.name));
    } catch (e) {
      toast.error("Could not export", { description: (e as Error).message });
    }
  };
  const owner = useOwnerName(f.owner_user_id);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-testid={`saved-funnel-${f.id}`}>
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/funnels/${f.id}`} className="truncate rounded text-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{f.name}</Link>
          <Badge variant={f.visibility === "workspace" ? "secondary" : "outline"} className="font-normal">{visibilityLabel(f.visibility)}</Badge>
          {f.archived && <Badge variant="outline" className="font-normal">Archived</Badge>}
        </div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{f.description || f.definition.steps.map((s, i) => stepName(s, i)).join(", ")}</p>
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">{STEP_COUNT_TEXT(f.definition.steps.length)}, {periodText(f.definition.period)}</p>
      <p className="text-xs text-muted-foreground">{mine ? "You" : owner}{f.updated_at ? `, ${new Date(f.updated_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}, version {f.version}</p>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${f.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {f.can_edit && !f.archived && <DropdownMenuItem onSelect={() => navigate(`/funnels/${f.id}/edit`)}><Pencil /> Edit</DropdownMenuItem>}
          <DropdownMenuItem disabled={!canWrite || dup.isPending} onSelect={() => dup.mutate()}><Copy /> Duplicate</DropdownMenuItem>
          <DropdownMenuItem onSelect={exportIt}><Download /> Export JSON</DropdownMenuItem>
          {f.can_edit && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={arch.isPending} onSelect={() => arch.mutate()}>{f.archived ? <><Undo2 /> Restore</> : <><Archive /> Archive</>}</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function useOwnerName(userId: string): string {
  const { data } = useWorkspaceMembers();
  return data?.find((m) => m.user_id === userId)?.name ?? "A teammate";
}

export function FunnelLibrary({ scope }: { scope: "mine" | "shared" }) {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const [archived, setArchived] = useState(false);
  const q = useQuery({
    queryKey: queryKeys.funnel.saved(workspaceId, { scope, archived }),
    queryFn: ({ signal }) => savedFunnelsApi.list({ scope, archived }, signal),
    enabled: !!workspaceId,
  });
  const funnels = q.data?.funnels ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {scope === "mine" ? "Funnels you made. Private ones are only visible to you." : "Funnels an owner or admin shared with the workspace. Anyone can open and run them, and copy them to change."}
          {q.data && <span className="ml-1 tabular-nums">{q.data.active} of {q.data.limit || MAX_SAVED_FUNNELS} funnels in the workspace.</span>}
        </p>
        <div className="flex items-center gap-2">
          <Switch id={`archived-${scope}`} checked={archived} onCheckedChange={setArchived} />
          <Label htmlFor={`archived-${scope}`} className="cursor-pointer text-sm font-normal">Show archived</Label>
        </div>
      </div>
      {q.isError ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> Could not load the funnels. {(q.error as Error)?.message}</span>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>Retry</Button>
        </div>
      ) : q.isPending ? (
        <div className="divide-y rounded-xl border bg-card" aria-busy="true" aria-label="Loading funnels">
          {[0, 1, 2].map((i) => <div key={i} className="flex items-center gap-4 px-4 py-3"><div className="flex-1 space-y-1.5"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-64" /></div><Skeleton className="h-4 w-24" /></div>)}
        </div>
      ) : funnels.length === 0 ? (
        <Empty className="rounded-xl border border-dashed py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon"><Filter /></EmptyMedia>
            <EmptyTitle>{archived ? "No archived funnels" : scope === "mine" ? "You have no funnels yet" : "Nothing is shared yet"}</EmptyTitle>
            <EmptyDescription>
              {archived ? "Archived funnels appear here and can be restored." : scope === "mine" ? "Build your own: pick the steps, add rules such as company size or industry, and see the counts as you go." : "When an owner or admin shares a funnel with the workspace, it shows up here."}
            </EmptyDescription>
          </EmptyHeader>
          {!archived && scope === "mine" && <EmptyContent><NewFunnelMenu /></EmptyContent>}
        </Empty>
      ) : (
        <ul className="divide-y rounded-xl border bg-card" aria-label={scope === "mine" ? "My funnels" : "Shared funnels"}>
          {funnels.map((f) => <Row key={f.id} f={f} mine={f.owner_user_id === user?.id} />)}
        </ul>
      )}
    </div>
  );
}
