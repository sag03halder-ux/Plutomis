"use client";

/** "Created by <Pluto name>": a small badge on campaigns, lead sheets, templates and docs Pluto made, so people can see them and change them. */

import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { copilotApi, type AiCreatedRef } from "@/lib/api/copilot-api";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type AiCreatedType = "campaign" | "lead_sheet" | "template" | "doc";

/** Every object of one type Pluto created in this workspace, by id. Empty when marking is off or nothing was created. */
export function useAiCreated(type: AiCreatedType) {
  const { workspaceId } = useWorkspace();
  const q = useQuery({
    queryKey: ["copilot", workspaceId, "ai-created", type],
    enabled: !!workspaceId,
    queryFn: () => copilotApi.aiCreated(type),
    staleTime: 60_000,
    retry: false,
  });
  const byId = new Map<string, AiCreatedRef>((q.data?.items ?? []).map((i) => [i.entity_id, i]));
  return { byId, name: q.data?.name ?? "Pluto", isLoading: q.isLoading };
}

export function AiCreatedBadge({ type, id, className, compact }: { type: AiCreatedType; id: string | null | undefined; className?: string; compact?: boolean }) {
  const { byId, name } = useAiCreated(type);
  const ref = id ? byId.get(id) : undefined;
  if (!ref) return null;
  const when = new Date(ref.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span data-testid="ai-created-badge" className={cn("inline-flex shrink-0 items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary", className)}>
          <Sparkles className="size-3" aria-hidden />
          {compact ? "AI" : `Created by ${name}`}
        </span>
      </TooltipTrigger>
      <TooltipContent>Made by {name} on {when}. Review it and change anything you like.</TooltipContent>
    </Tooltip>
  );
}
