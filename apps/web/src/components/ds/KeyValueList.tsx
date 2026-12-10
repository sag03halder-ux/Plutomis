import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface KeyValue {
  label: string;
  value: ReactNode;
  /** Muted dash with a hint when the value is unknown. */
  hint?: string;
}

/** Label and value pairs as a real description list. Unknown is a muted dash, never an empty gap. */
export function KeyValueList({ items, columns = 1, className }: { items: KeyValue[]; columns?: 1 | 2; className?: string }) {
  return (
    <dl className={cn("grid gap-x-6 gap-y-3 text-sm", columns === 2 && "sm:grid-cols-2", className)}>
      {items.map((it) => {
        const empty = it.value === null || it.value === undefined || it.value === "";
        return (
          <div key={it.label} className="grid min-w-0 grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-baseline gap-x-3">
            <dt className="text-muted-foreground">{it.label}</dt>
            <dd className="min-w-0 break-words font-medium">
              {empty ? (
                <span className="font-normal text-muted-foreground" title={it.hint}>
                  -
                </span>
              ) : (
                it.value
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
