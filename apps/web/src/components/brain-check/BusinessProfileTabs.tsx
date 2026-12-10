"use client";

/**
 * Settings > Business profile has three tabs: the profile itself, the Brain check and Learning. The sidebar does not grow: the other tabs live here, chosen with
 * `?view=brain-check` or `?view=learning` (so Today, the Docs header and the agent can link straight to it).
 */
import { Suspense, lazy } from "react";
import { useSearchParams } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const BusinessProfileSettings = lazy(() => import("@/components/business-profile/BusinessProfileSettings"));
const BrainCheckTab = lazy(() => import("./BrainCheckTab"));
const LearningTab = lazy(() => import("@/components/learning/LearningTab"));

const VIEWS = [
  { id: "profile", label: "Profile" },
  { id: "brain-check", label: "Brain check" },
  { id: "learning", label: "Learning" },
] as const;

export default function BusinessProfileTabs() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("view");
  const view = raw === "brain-check" ? "brain-check" : raw === "learning" ? "learning" : "profile";
  const go = (id: string) => {
    const next = new URLSearchParams(params);
    if (id === "profile") next.delete("view"); else next.set("view", id);
    next.delete("fill");
    next.delete("section");
    setParams(next, { replace: true });
  };
  return (
    <div className="space-y-5">
      <div role="tablist" aria-label="Business profile" className="flex gap-1 border-b">
        {VIEWS.map((v) => (
          <button
            key={v.id} role="tab" type="button" id={`bp-tab-${v.id}`} aria-selected={view === v.id} aria-controls={`bp-panel-${v.id}`} onClick={() => go(v.id)}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors", view === v.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`bp-panel-${view}`} aria-labelledby={`bp-tab-${view}`}>
        <Suspense fallback={<Skeleton className="h-64 w-full" />}>{view === "brain-check" ? <BrainCheckTab /> : view === "learning" ? <LearningTab /> : <BusinessProfileSettings />}</Suspense>
      </div>
    </div>
  );
}
