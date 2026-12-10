"use client";

import { Link } from "react-router-dom";
import { BookOpenIcon, FileTextIcon, MegaphoneIcon, TableIcon, UserIcon, type LucideIcon } from "lucide-react";
import type { DocBacklink } from "@/lib/api/docs-api";

const ICONS: Record<string, LucideIcon> = { doc: BookOpenIcon, lead: UserIcon, campaign: MegaphoneIcon, lead_sheet: TableIcon };

export function Backlinks({ items }: { items: DocBacklink[] }) {
  return (
    <section className="space-y-3" aria-label="Backlinks">
      <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
        Mentioned in
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{items.length}</span>
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing links to this doc yet. Mention it with @ in another doc to see it here.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((b) => {
            const Icon = ICONS[b.type] ?? FileTextIcon;
            const row = (
              <>
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{b.label ?? "Untitled"}</span>
                <span className="text-xs text-muted-foreground">{b.type === "lead_sheet" ? "Lead sheet" : b.type[0]!.toUpperCase() + b.type.slice(1)}</span>
              </>
            );
            return (
              <li key={`${b.type}/${b.id}`}>
                {b.href ? (
                  <Link to={b.href} className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2 transition-colors hover:bg-accent">{row}</Link>
                ) : (
                  <div className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2">{row}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
