"use client";

/**
 * The list of messages in a follow-up sequence, shared by the LinkedIn and the email modal. A vertical timeline from
 * tablet up, a row of cards you scroll sideways on a phone. Selecting and removing are separate buttons with names.
 *
 * From tablet up the rail stays in view while the editor beside it scrolls (sticky inside the modal body), is never
 * taller than that body (see the container in ModalShell) and scrolls on its own when there are many steps.
 */
import { useEffect, useRef } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface RailItem {
  title: string;
  /** "1 day after they connect". */
  meta: string;
  /** Nothing is written in it yet. */
  empty: boolean;
  /** Written by AI with no goal yet (the goal is required). */
  needsGoal?: boolean;
}

export function SequenceRail({
  heading,
  items,
  selected,
  addLabel,
  onSelect,
  onRemove,
  onAdd,
}: {
  heading: string;
  items: RailItem[];
  selected: number;
  addLabel: string;
  onSelect: (index: number) => void;
  onRemove: (index: number) => void;
  onAdd: () => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  // Keep the selected step visible inside the rail's own scroll (a step added at the end of a long list, for example).
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected, items.length]);

  return (
    <nav aria-label={heading} className="flex shrink-0 flex-col border-b bg-muted/30 md:w-72 md:border-b-0 md:border-r">
      <div className="flex min-h-0 flex-col md:sticky md:top-0 md:max-h-[100cqh]">
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-1 pt-3 md:py-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{heading}</p>
          <Button type="button" variant="outline" size="sm" onClick={onAdd} aria-label={addLabel} className="h-9 gap-1.5 md:h-8">
            <Plus className="size-4" aria-hidden />
            <span className="hidden sm:inline">{addLabel}</span>
          </Button>
        </div>
        <ol
          ref={list}
          className={cn(
            "m-0 flex list-none gap-2 overflow-x-auto px-4 pb-3 pt-1 md:min-h-0 md:flex-1 md:flex-col md:gap-1 md:overflow-y-auto md:overflow-x-visible md:overscroll-contain md:px-3 md:pb-4",
          )}
        >
          {items.map((it, i) => {
            const isSelected = i === selected;
            return (
              <li key={i} className="group relative flex min-w-[11.5rem] shrink-0 items-stretch md:min-w-0 md:[&:not(:last-child)]:after:absolute md:[&:not(:last-child)]:after:-bottom-[18px] md:[&:not(:last-child)]:after:left-6 md:[&:not(:last-child)]:after:top-[calc(50%+14px)] md:[&:not(:last-child)]:after:w-px md:[&:not(:last-child)]:after:bg-border">
                <button
                  type="button"
                  onClick={() => onSelect(i)}
                  aria-current={isSelected ? "true" : undefined}
                  className={cn(
                    "flex min-h-14 w-full min-w-0 items-center gap-3 rounded-lg border p-2.5 pr-11 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                    isSelected ? "border-primary/40 bg-background shadow-sm" : "border-transparent hover:border-border hover:bg-background/70",
                  )}
                >
                  <span
                    className={cn(
                      "relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
                      isSelected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground",
                    )}
                  >
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium leading-5">{it.title}</span>
                    <span className="block text-xs leading-4 text-muted-foreground">{it.meta}</span>
                    {it.empty && <span className="block text-xs text-warning-fg">Nothing written yet</span>}
                    {it.needsGoal && <span className="block text-xs text-warning-fg">Needs a goal</span>}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(i)}
                  aria-label={`Remove ${it.title}`}
                  className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-danger-bg hover:text-danger-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </nav>
  );
}
