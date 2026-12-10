"use client";

/**
 * /canvas: the boards of the workspace. Same page pattern as Posts (header, filter pills, search, cards, empty state).
 * Boards are for planning campaigns and content; cards on them point at live records.
 */

import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Archive, ArchiveRestore, Copy, LayoutGrid, Link2, Loader2, Lock, MoreHorizontal, Pencil, Plus, Search, StickyNote, Trash2, Users, Diamond } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CanvasThumb } from "@/components/canvas/CanvasThumb";
import { timeAgo } from "@/components/posts/post-model";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { archiveCanvas, createCanvas, deleteCanvas, duplicateCanvas, listCanvases, updateCanvas, type CanvasListItem } from "@/lib/api/canvas-api";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

const GRID_CLASS = "grid gap-4 sm:grid-cols-2 lg:grid-cols-3";
/** a quiet dotted surface, the same dots as the board, so a thumbnail looks like a small window onto it */
const DOTS = { backgroundImage: "radial-gradient(hsl(var(--foreground) / 0.13) 1px, transparent 1px)", backgroundSize: "14px 14px" } as const;

type View = "active" | "archived";
const VIEWS: { value: View; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "archived", label: "Archived" },
];

export default function CanvasesPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const [view, setView] = useState<View>("active");
  const [search, setSearch] = useState("");
  const [renameTarget, setRenameTarget] = useState<CanvasListItem | null>(null);
  const [renameText, setRenameText] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<CanvasListItem | null>(null);

  const archived = view === "archived";
  const list = useQuery({
    queryKey: queryKeys.canvas.list(workspaceId, archived),
    queryFn: ({ signal }) => listCanvases(archived, signal),
    enabled: !!workspaceId,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.canvas.all(workspaceId) });
  const fail = (err: unknown) => toast.error(err instanceof Error ? err.message : "Something went wrong");

  const create = useMutation({
    mutationFn: () => createCanvas({}),
    onSuccess: (c) => {
      void refresh();
      navigate(`/canvas/${c.id}`);
    },
    onError: fail,
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => duplicateCanvas(id),
    onSuccess: () => {
      toast.success("Duplicated");
      void refresh();
    },
    onError: fail,
  });
  const archive = useMutation({
    mutationFn: ({ id, value }: { id: string; value: boolean }) => archiveCanvas(id, value),
    onSuccess: (_d, v) => {
      toast.success(v.value ? "Canvas archived" : "Canvas restored");
      void refresh();
    },
    onError: fail,
  });
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => updateCanvas(id, { title }),
    onSuccess: () => {
      setRenameTarget(null);
      void refresh();
    },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteCanvas(id),
    onSuccess: () => {
      setDeleteTarget(null);
      toast.success("Canvas deleted");
      void refresh();
    },
    onError: fail,
  });

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (list.data ?? []).filter((c) => !q || c.title.toLowerCase().includes(q) || (c.description ?? "").toLowerCase().includes(q));
  }, [list.data, search]);
  const searching = search.trim().length > 0;

  const showNewTile = !archived && !searching;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Canvas</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">Plan campaigns and content on a board. Cards stay linked to your campaigns, lead sheets, leads and posts.</p>
        </div>
        <Button onClick={() => create.mutate()} disabled={create.isPending}>
          {create.isPending ? <Loader2 className="animate-spin" /> : <Plus />} New canvas
        </Button>
      </div>

      {/* Filters + search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Show canvases" className="flex w-fit gap-1 rounded-full border bg-muted/50 p-1">
          {VIEWS.map((v) => {
            const active = view === v.value;
            return (
              <button
                key={v.value}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setView(v.value)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                  active ? "bg-foreground text-background shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {v.label}
              </button>
            );
          })}
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search canvases" aria-label="Search canvases" className="h-9 pl-9" />
        </div>
      </div>

      {/* List */}
      {list.isLoading ? (
        <div className={GRID_CLASS} aria-busy="true" aria-label="Loading canvases">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="overflow-hidden rounded-2xl border bg-card">
              <Skeleton className="h-40 w-full rounded-none" />
              <div className="space-y-3 border-t p-4">
                <Skeleton className="h-4 w-2/3" />
                <div className="space-y-1.5">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-4/5" />
                </div>
                <div className="flex justify-between pt-1">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-3 w-16" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : list.isError ? (
        <Empty className="rounded-2xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutGrid />
            </EmptyMedia>
            <EmptyTitle>Could not load canvases</EmptyTitle>
            <EmptyDescription>{(list.error as Error)?.message || "Check your connection and try again."}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={() => list.refetch()}>
              Try again
            </Button>
          </EmptyContent>
        </Empty>
      ) : items.length === 0 && !showNewTile ? (
        <Empty className="rounded-2xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">{searching ? <Search /> : <Archive />}</EmptyMedia>
            <EmptyTitle>{searching ? "No canvases match your search" : "No archived canvases"}</EmptyTitle>
            <EmptyDescription>{searching ? "Try a different keyword, or clear the search." : "Archived boards are kept here and stay read only."}</EmptyDescription>
          </EmptyHeader>
          {searching && (
            <EmptyContent>
              <Button variant="outline" onClick={() => setSearch("")}>
                Clear search
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-5 rounded-2xl border border-dashed px-6 py-16 text-center" style={DOTS}>
          <div className="flex items-center gap-2" aria-hidden>
            <span className="flex size-12 -rotate-6 items-center justify-center rounded-xl border border-amber-300/80 bg-amber-100 shadow-sm dark:border-amber-400/30 dark:bg-amber-400/15">
              <StickyNote className="size-5 text-amber-700 dark:text-amber-300" />
            </span>
            <span className="flex size-12 items-center justify-center rounded-xl border bg-card shadow-sm">
              <Link2 className="size-5 text-primary" />
            </span>
            <span className="flex size-12 rotate-6 items-center justify-center rounded-xl border border-violet-300/80 bg-violet-100 shadow-sm dark:border-violet-400/30 dark:bg-violet-400/15">
              <Diamond className="size-5 text-violet-700 dark:text-violet-300" />
            </span>
          </div>
          <div className="max-w-md space-y-1.5">
            <p className="text-lg font-semibold tracking-tight">No canvases yet</p>
            <p className="text-sm text-muted-foreground">Start a board for a campaign or a content plan, then add cards that point at your real records.</p>
          </div>
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            {create.isPending ? <Loader2 className="animate-spin" /> : <Plus />} New canvas
          </Button>
        </div>
      ) : (
        <div className={GRID_CLASS}>
          {showNewTile && (
            <button
              type="button"
              onClick={() => create.mutate()}
              disabled={create.isPending}
              className="group flex min-h-20 flex-row items-center justify-center gap-4 rounded-2xl border-2 border-dashed bg-card/40 p-4 text-left sm:min-h-64 sm:flex-col sm:gap-3 sm:p-6 sm:text-center transition-[border-color,background-color,transform] hover:-translate-y-0.5 hover:border-primary/50 hover:bg-primary/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60 motion-reduce:transform-none motion-reduce:transition-none"
            >
              <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
                {create.isPending ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <Plus className="size-5" aria-hidden />}
              </span>
              <span className="space-y-0.5">
                <span className="block text-sm font-semibold">New canvas</span>
                <span className="block text-xs text-muted-foreground">Start with an empty board</span>
              </span>
            </button>
          )}
          {items.map((c) => (
            <div
              key={c.id}
              className="group relative flex flex-col overflow-hidden rounded-2xl border bg-card shadow-sm transition-[transform,box-shadow,border-color] hover:-translate-y-0.5 hover:border-foreground/25 hover:shadow-lg focus-within:border-foreground/25 motion-reduce:transform-none motion-reduce:transition-none"
            >
              <Link to={`/canvas/${c.id}`} className="flex flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" aria-label={`Open ${c.title}`}>
                <CanvasThumb preview={c.preview} className="h-40 w-full border-b bg-muted/40 p-4" style={DOTS} />
                <div className="flex flex-1 flex-col gap-1.5 p-4">
                  <p className="truncate pr-6 text-[15px] font-semibold leading-snug tracking-tight">{c.title}</p>
                  {c.description ? <p className="line-clamp-2 text-sm leading-snug text-muted-foreground">{c.description}</p> : null}
                  <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-xs text-muted-foreground">
                    <span>
                      {c.node_count} item{c.node_count === 1 ? "" : "s"}
                    </span>
                    <span className="inline-flex items-center gap-1" title="Cards linked to records">
                      <Link2 className="size-3" aria-hidden /> {c.record_count} record{c.record_count === 1 ? "" : "s"}
                    </span>
                    <span className="inline-flex items-center gap-1" title={c.visibility === "private" ? "Only you can open this canvas" : "Everyone in the workspace can open this canvas"}>
                      {c.visibility === "private" ? <Lock className="size-3" aria-hidden /> : <Users className="size-3" aria-hidden />}
                      {c.visibility === "private" ? "Private" : "Workspace"}
                    </span>
                    {timeAgo(c.updated_at) && <span className="ml-auto">Edited {timeAgo(c.updated_at)}</span>}
                  </div>
                </div>
              </Link>
              {/* Siblings of the card link, not children, so opening the menu never opens the board */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon"
                    className="absolute right-2.5 top-2.5 size-8 bg-card/90 opacity-0 shadow-sm backdrop-blur-sm focus:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 max-sm:opacity-100"
                    aria-label={`Actions for ${c.title}`}
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => {
                      setRenameTarget(c);
                      setRenameText(c.title);
                    }}
                  >
                    <Pencil /> Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => duplicate.mutate(c.id)}>
                    <Copy /> Duplicate
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => archive.mutate({ id: c.id, value: !archived })}>
                    {archived ? <ArchiveRestore /> : <Archive />} {archived ? "Restore" : "Archive"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDeleteTarget(c)}>
                    <Trash2 /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ))}
        </div>
      )}

      <Dialog open={!!renameTarget} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent className="max-w-sm">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (renameTarget && renameText.trim()) rename.mutate({ id: renameTarget.id, title: renameText.trim() });
            }}
            className="space-y-4"
          >
            <DialogHeader>
              <DialogTitle>Rename canvas</DialogTitle>
            </DialogHeader>
            <Input autoFocus value={renameText} maxLength={200} onChange={(e) => setRenameText(e.target.value)} aria-label="Canvas title" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!renameText.trim() || rename.isPending}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this canvas?</AlertDialogTitle>
            <AlertDialogDescription>"{deleteTarget?.title}" and its notes and connectors will be removed. The records its cards point to are not affected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep canvas</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => deleteTarget && remove.mutate(deleteTarget.id)}>
              Delete canvas
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
