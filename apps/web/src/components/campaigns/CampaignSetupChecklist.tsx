"use client";

/** The setup checklist of a draft campaign, shown at the top of Overview. Blocking items are what Start enforces. */
import { Link } from "react-router-dom";
import { Check, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ds/SectionCard";
import { Tag } from "@/components/ds/StatusBadge";
import { setupProgress, startBlockers, type SetupItem, type SetupTab } from "@/lib/campaign-setup";
import { cn } from "@/lib/utils";

export function CampaignSetupChecklist({ items, onOpenTab, onStart, isStarting }: { items: SetupItem[]; onOpenTab: (tab: SetupTab) => void; onStart: () => void; isStarting: boolean }) {
  const { done, total } = setupProgress(items);
  const blockers = startBlockers(items);
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div data-testid="setup-checklist">
      <SectionCard
        title="Setup"
        description={
          blockers.length > 0 ? `Waiting for: ${blockers.map((b) => b.label.toLowerCase()).join(", ")}` : "Everything that is needed is done. You can start the campaign."
        }
        actions={
          <Button onClick={onStart} disabled={isStarting || blockers.length > 0} className="h-11 gap-1.5 sm:h-9">
            {isStarting ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
            Start campaign
          </Button>
        }
      >
        <div className="mb-4 flex items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Setup progress">
            <div className="h-full rounded-full bg-primary transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
          </div>
          <p className="shrink-0 text-sm tabular-nums text-muted-foreground">
            {done} of {total} done
          </p>
        </div>
        <ul className="m-0 list-none divide-y p-0">
          {items.map((item) => (
            <li key={item.key} className="flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0 sm:flex-nowrap">
              <span
                className={cn(
                  "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs",
                  item.done ? "border-success bg-success text-white" : "border-border bg-background text-muted-foreground",
                )}
              >
                {item.done ? <Check className="size-3.5" aria-hidden /> : <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/60" />}
                <span className="sr-only">{item.done ? "Done" : item.blocking ? "Required" : "Optional"}</span>
              </span>
              <div className="min-w-0 flex-1 basis-56">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {item.label}
                  {!item.done && !item.blocking && <Tag>Optional</Tag>}
                </p>
                <p className="mt-0.5 text-sm text-muted-foreground">{item.detail}</p>
              </div>
              {!item.done && item.href && item.action && (
                <Button asChild variant="outline" size="sm" className="h-11 shrink-0 sm:h-9">
                  <Link to={item.href}>{item.action}</Link>
                </Button>
              )}
              {!item.done && item.tab && item.action && (
                <Button variant="outline" size="sm" className="h-11 shrink-0 sm:h-9" onClick={() => onOpenTab(item.tab as SetupTab)}>
                  {item.action}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </SectionCard>
    </div>
  );
}
