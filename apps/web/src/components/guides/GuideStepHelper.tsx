import { useSearchParams } from "react-router-dom";
import { PlayIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tourById, type TourId } from "@/content/guides";
import { useTourOptional } from "./TourProvider";

/**
 * The small "Guide this step" helper. It appears only when the address carries `?guide=<tour>` (the welcome dialog adds it), sits in the
 * corner without covering the page, starts the tour only when the person clicks it, and goes away when dismissed.
 */
export function GuideStepHelper() {
  const [params, setParams] = useSearchParams();
  const tour = useTourOptional();
  const id = params.get("guide");
  const def = id ? tourById(id) : undefined;
  if (!def || !tour) return null;
  const clear = () => setParams((p) => { const n = new URLSearchParams(p); n.delete("guide"); return n; }, { replace: true });
  return (
    <div role="region" aria-label="Guide this step" className="fixed bottom-4 left-4 z-40 flex max-w-[calc(100vw-2rem)] items-center gap-1 rounded-full border bg-popover py-1 pl-1 pr-1 shadow-lg print:hidden" data-testid="guide-step-helper">
      <Button type="button" size="sm" className="rounded-full" onClick={() => { tour.start(def.id as TourId); clear(); }}>
        <PlayIcon /> Guide this step
      </Button>
      <Button type="button" variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground" aria-label="Dismiss the guide helper" onClick={clear}><XIcon /></Button>
    </div>
  );
}
