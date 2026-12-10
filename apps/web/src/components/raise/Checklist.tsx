import { Link } from "react-router-dom";
import { Check, Circle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ChecklistItem } from "@/lib/funding-raise";
import { cn } from "@/lib/utils";
import { AddInvestorTemplatesButton } from "./AddInvestorTemplatesButton";

/** The steps of a raise, each done or next, with one link. Derived from what is saved, never ticked by hand. */
export function Checklist({ items, canWrite, onTemplatesAdded }: { items: ChecklistItem[]; canWrite: boolean; onTemplatesAdded?: () => void }) {
  const firstOpen = items.findIndex((i) => !i.done);
  const done = items.filter((i) => i.done).length;
  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground" aria-live="polite">{done} of {items.length} done</p>
      <ol className="divide-y rounded-lg border" aria-label="Raise checklist">
        {items.map((i, idx) => (
          <li key={i.id} className={cn("flex flex-wrap items-start gap-x-3 gap-y-2 p-3", idx === firstOpen && "bg-muted/40")} data-testid={`check-${i.id}`} data-done={i.done}>
            <span className="mt-0.5 shrink-0" aria-hidden>{i.done ? <Check className="size-4 text-emerald-600 dark:text-emerald-400" /> : <Circle className="size-4 text-muted-foreground" />}</span>
            <div className="min-w-0 flex-1 basis-40">
              <p className="text-sm font-medium">{i.label}<span className="sr-only">{i.done ? " (done)" : idx === firstOpen ? " (next)" : " (not done)"}</span></p>
              <p className="text-sm text-muted-foreground">{i.detail}</p>
            </div>
            {i.to && <Button asChild variant={idx === firstOpen ? "default" : "outline"} size="sm" className="shrink-0 max-sm:h-11 max-sm:ml-7"><Link to={i.to}>{i.done ? "Open" : "Do this"}</Link></Button>}
            {i.action === "templates" && canWrite && <AddInvestorTemplatesButton size="sm" label="Add messages" variant={idx === firstOpen ? "default" : "outline"} className="shrink-0 max-sm:h-11 max-sm:w-full" onAdded={onTemplatesAdded} />}
          </li>
        ))}
      </ol>
    </div>
  );
}
