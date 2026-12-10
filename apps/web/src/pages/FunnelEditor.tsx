"use client";

/** /funnels/new (blank, from a preset with ?preset=<id>) and /funnels/:id/edit: the funnel builder in a page. */
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { FunnelBuilder, type BuilderSeed } from "@/components/funnel/FunnelBuilder";
import { ApiError } from "@/lib/api/http";
import { savedFunnelsApi } from "@/lib/api/saved-funnels-api";
import { PRESETS, blankDefinition } from "@/lib/saved-funnel";
import { queryKeys } from "@/lib/query";

export default function FunnelEditorPage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const { workspaceId } = useWorkspace();
  const q = useQuery({ queryKey: queryKeys.funnel.savedOne(workspaceId, id), queryFn: ({ signal }) => savedFunnelsApi.get(id!, signal), enabled: !!workspaceId && !!id, retry: false, refetchOnWindowFocus: false });
  const seed = useMemo<BuilderSeed | undefined>(() => {
    const preset = PRESETS.find((p) => p.id === sp.get("preset"));
    return preset ? { name: preset.name, description: preset.description, definition: preset.definition() } : { name: "", description: "", definition: blankDefinition() };
  }, [sp]);
  const back = id ? `/funnels/${id}` : "/funnels?tab=mine";
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      <div className="space-y-2">
        <Link to={back} className="inline-flex items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="size-3.5" /> {id ? "Back to the funnel" : "Funnels"}</Link>
        <h1 className="text-2xl font-semibold tracking-tight">{id ? "Edit funnel" : "New funnel"}</h1>
        <p className="text-sm text-muted-foreground">Pick the steps, add rules if you need them, and watch the counts change on the right.</p>
      </div>
      {id ? (
        q.isPending ? <Skeleton className="h-64 w-full" /> : q.isError || !q.data ? (
          <Empty className="rounded-xl border border-dashed py-14">
            <EmptyHeader>
              <EmptyMedia variant="icon"><ArrowLeft /></EmptyMedia>
              <EmptyTitle>{q.error instanceof ApiError && q.error.status === 404 ? "Funnel not found" : "Could not load the funnel"}</EmptyTitle>
              <EmptyDescription>{(q.error as Error)?.message}</EmptyDescription>
            </EmptyHeader>
            <Button asChild variant="outline"><Link to="/funnels">Back to Funnels</Link></Button>
          </Empty>
        ) : <FunnelBuilder key={`${q.data.id}-${q.data.version}`} funnel={q.data} />
      ) : <FunnelBuilder key={sp.get("preset") ?? "blank"} seed={seed} />}
    </div>
  );
}
