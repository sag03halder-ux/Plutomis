"use client";

/**
 * /canvas/:id. Loads the board and mounts the editor (React Flow, lazy-loaded with this route).
 * Local edits live in the editor; this page owns loading, reloading after a conflict, and the board-level actions.
 */

import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollFrame } from "@/components/ds/ScrollFrame";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import { archiveCanvas, deleteCanvas, duplicateCanvas, getCanvas, updateCanvas, type CanvasDetail } from "@/lib/api/canvas-api";
import { queryKeys } from "@/lib/query";

const CanvasEditor = lazy(() => import("@/components/canvas/CanvasEditor"));

/** The same frame as the editor (header, dotted board, tool dock), so the page does not jump when the board arrives. */
function BoardSkeleton() {
  const pulse = "motion-reduce:animate-none";
  return (
    <ScrollFrame className="flex-col" aria-busy="true" aria-label="Loading canvas">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-2 sm:px-4">
        <Skeleton className={`size-9 rounded-lg ${pulse}`} />
        <Skeleton className={`h-5 w-44 ${pulse}`} />
        <Skeleton className={`hidden h-6 w-24 rounded-full md:block ${pulse}`} />
        <div className="ml-auto flex items-center gap-2">
          <Skeleton className={`h-9 w-24 rounded-xl ${pulse}`} />
          <Skeleton className={`size-9 rounded-lg ${pulse}`} />
        </div>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden" style={{ backgroundImage: "radial-gradient(hsl(var(--foreground) / 0.13) 1px, transparent 1px)", backgroundSize: "20px 20px" }}>
        <Skeleton className={`absolute left-[8%] top-[16%] h-32 w-52 rounded-xl ${pulse}`} />
        <Skeleton className={`absolute left-[34%] top-[16%] h-32 w-52 rounded-xl ${pulse}`} />
        <Skeleton className={`absolute left-[20%] top-[46%] h-24 w-64 rounded-xl ${pulse}`} />
        <Skeleton className={`absolute left-[60%] top-[28%] h-24 w-40 rounded-full ${pulse}`} />
        <Skeleton className={`absolute bottom-4 left-1/2 h-14 w-[22rem] max-w-[calc(100%-1rem)] -translate-x-1/2 rounded-2xl ${pulse}`} />
      </div>
    </ScrollFrame>
  );
}

export default function CanvasBoardPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const [initial, setInitial] = useState<CanvasDetail | null>(null);
  const [epoch, setEpoch] = useState(0);

  const query = useQuery({
    queryKey: queryKeys.canvas.detail(workspaceId, id),
    queryFn: ({ signal }) => getCanvas(id!, signal),
    enabled: !!workspaceId && !!id,
    staleTime: 0,
    // Cards (status, names) refresh in the background; nodes you are editing are never replaced by a refetch.
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });

  useEffect(() => setInitial(null), [id]);
  useEffect(() => {
    if (query.data && (!initial || initial.canvas.id !== query.data.canvas.id)) setInitial(query.data);
  }, [query.data, initial]);

  const reload = useCallback(async () => {
    const res = await query.refetch();
    if (res.data) {
      setInitial(res.data);
      setEpoch((e) => e + 1);
    }
  }, [query]);

  const refreshLists = () => qc.invalidateQueries({ queryKey: queryKeys.canvas.all(workspaceId) });
  const fail = (err: unknown) => toast.error(err instanceof Error ? err.message : "Something went wrong");

  const rename = useMutation({
    mutationFn: (title: string) => updateCanvas(id!, { title }),
    onSuccess: () => refreshLists(),
    onError: fail,
  });
  const visibility = useMutation({
    mutationFn: (v: "workspace" | "private") => updateCanvas(id!, { visibility: v }),
    onSuccess: (_d, v) => {
      toast.success(v === "private" ? "Only you can open this canvas" : "Shared with the workspace");
      void refreshLists();
    },
    onError: fail,
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => archiveCanvas(id!, archived),
    onSuccess: (_d, archived) => {
      toast.success(archived ? "Canvas archived" : "Canvas restored");
      void refreshLists();
    },
    onError: fail,
  });

  if (query.isError && !initial) {
    const notFound = query.error instanceof ApiError && query.error.status === 404;
    return (
      <Empty className="m-auto max-w-md rounded-xl border border-dashed py-16">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LayoutGrid />
          </EmptyMedia>
          <EmptyTitle>{notFound ? "Canvas not found" : "Could not load this canvas"}</EmptyTitle>
          <EmptyDescription>{notFound ? "It may have been deleted, or it is private to someone else." : (query.error as Error)?.message}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => navigate("/canvas")}>
              All canvases
            </Button>
            {!notFound && <Button onClick={() => query.refetch()}>Try again</Button>}
          </div>
        </EmptyContent>
      </Empty>
    );
  }

  if (!initial) return <BoardSkeleton />;

  const detail: CanvasDetail = { ...initial, canvas: query.data?.canvas ?? initial.canvas };

  return (
    <Suspense fallback={<BoardSkeleton />}>
      <CanvasEditor
        key={`${initial.canvas.id}:${epoch}`}
        detail={detail}
        serverCards={query.data?.cards ?? initial.cards}
        proposals={query.data?.proposals ?? initial.proposals}
        onReload={reload}
        onRename={async (title) => {
          await rename.mutateAsync(title);
          await query.refetch();
        }}
        onDuplicate={async () => {
          try {
            const copy = await duplicateCanvas(id!);
            void refreshLists();
            toast.success("Duplicated");
            navigate(`/canvas/${copy.id}`);
          } catch (err) {
            fail(err);
          }
        }}
        onArchive={(archived) => archive.mutate(archived, { onSuccess: () => void query.refetch() })}
        onVisibility={(v) => visibility.mutate(v, { onSuccess: () => void query.refetch() })}
        onDelete={async () => {
          try {
            await deleteCanvas(id!);
            void refreshLists();
            toast.success("Canvas deleted");
            navigate("/canvas", { replace: true });
          } catch (err) {
            fail(err);
          }
        }}
      />
    </Suspense>
  );
}
