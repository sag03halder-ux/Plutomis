"use client";

/**
 * "What is still needed before you press Start", at the end of a launch plan. Every line is read from the campaign and its sender now, so it is true today
 * and not only when the plan ran. There is no Start button here: starting a campaign is always a person's decision, on the campaign page.
 */

import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, CircleAlert, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { proactiveApi } from "@/lib/api/proactive-api";
import { cn } from "@/lib/utils";

export function LaunchChecklist({ planId }: { planId: string }) {
  const { workspaceId } = useWorkspace();
  const q = useQuery({ queryKey: ["copilot", workspaceId, "plan", planId, "checklist"], queryFn: () => proactiveApi.checklist(planId), staleTime: 15_000, retry: false });
  if (q.isPending) return <div className="space-y-2 border-t px-4 py-3" aria-busy="true"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-10 w-full" /></div>;
  if (q.isError) return <p role="alert" className="border-t px-4 py-3 text-xs text-muted-foreground">The checklist could not be loaded. Open the campaign to check it by hand.</p>;
  const c = q.data;
  if (!c) return null;
  return (
    <div className="border-t px-4 py-3" data-testid="launch-checklist">
      <p className="text-sm font-medium">What is still needed before you press Start</p>
      <ul className="mt-2 space-y-2" aria-label="Before you press Start">
        {c.items.map((i) => (
          <li key={i.key} className="flex items-start gap-2.5">
            <span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full", i.state === "ok" ? "bg-success-bg text-success-fg" : i.state === "todo" ? "bg-warning-bg text-warning-fg" : "bg-info-bg text-info-fg")}>
              {i.state === "ok" ? <Check aria-hidden className="size-3" /> : i.state === "todo" ? <CircleAlert aria-hidden className="size-3" /> : <Info aria-hidden className="size-3" />}
              <span className="sr-only">{i.state === "ok" ? "Done: " : i.state === "todo" ? "Still needed: " : "To know: "}</span>
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm">{i.label}</p>
              <p className="text-xs text-muted-foreground">{i.detail}{i.href && <> <Link to={i.href} className="font-medium text-primary hover:underline">Open</Link></>}</p>
            </div>
          </li>
        ))}
      </ul>
      <Button asChild size="sm" className="mt-3"><Link to={c.campaign.href}>Open the campaign <ArrowRight /></Link></Button>
    </div>
  );
}
