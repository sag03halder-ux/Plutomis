import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

/**
 * "Where this is used": the panel beside a setup form that lists every place the values are used, driven by a registry (an array of entries) so a
 * screen never hard codes the list. An entry has a name, optional status badge, lines of detail, the fields it reads (`reads`) and a link; `children`
 * is a custom body for entries that show live state (the trend monitor's last run).
 */
export interface WhereUsedEntry {
  id: string;
  name: string;
  badge?: ReactNode;
  /** plain lines under the name, in the muted small style */
  lines?: ReactNode[];
  /** the fields this consumer reads (shown as a short list) */
  reads?: { label: string }[];
  children?: ReactNode;
  href?: string;
  hrefLabel?: string;
  /** shown in place of the lines when there is nothing to say yet */
  empty?: ReactNode;
}

export function WhereUsed({ entries, title = "Where this is used", className, id }: { entries: WhereUsedEntry[]; title?: string; className?: string; id?: string }) {
  return (
    <aside id={id} className={cn("space-y-3", className)} aria-label={title}>
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="divide-y rounded-xl border bg-card text-sm">
        {entries.map((e) => (
          <div key={e.id} className="space-y-1 p-4" data-consumer={e.id}>
            <div className="flex flex-wrap items-center gap-2 font-medium">
              {e.name}
              {e.badge}
            </div>
            {e.children}
            {(e.lines ?? []).map((l, i) => (
              <p key={i} className="text-xs text-muted-foreground">
                {l}
              </p>
            ))}
            {!e.children && (e.lines?.length ?? 0) === 0 && e.empty && <p className="text-xs text-muted-foreground">{e.empty}</p>}
            {e.reads && e.reads.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                {e.reads.map((r) => (
                  <li key={r.label}>{r.label}</li>
                ))}
              </ul>
            )}
            {e.href && (
              <Link to={e.href} className="inline-block pt-1 text-xs text-primary hover:underline">
                {e.hrefLabel ?? "Open"}
              </Link>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
