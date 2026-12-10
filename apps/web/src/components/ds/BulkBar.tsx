"use client";

import type { ReactNode } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Replaces the toolbar when rows are selected: "3 selected", the bulk actions, and a way out. When the selection is only
 * the visible page of a longer list, `totalMatching` offers "Select all 412 matching".
 */
export function BulkBar({
  count,
  noun = "selected",
  totalMatching,
  onSelectAllMatching,
  onClear,
  children,
  className,
}: {
  count: number;
  noun?: string;
  totalMatching?: number;
  onSelectAllMatching?: () => void;
  onClear: () => void;
  /** Bulk actions: ghost buttons, destructive ones last and behind a ConfirmDialog. */
  children: ReactNode;
  className?: string;
}) {
  if (count <= 0) return null;
  const canSelectAll = onSelectAllMatching && totalMatching !== undefined && totalMatching > count;
  return (
    <div role="region" aria-label="Bulk actions" className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2 shadow-sm", className)}>
      <p className="text-sm font-medium tabular-nums" aria-live="polite">
        {count.toLocaleString("en-US")} {noun}
      </p>
      {canSelectAll && (
        <Button variant="link" size="sm" className="h-auto p-0" onClick={onSelectAllMatching}>
          Select all {totalMatching!.toLocaleString("en-US")} matching
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-1">{children}</div>
      <Button variant="ghost" size="sm" className="ml-auto" onClick={onClear}>
        <XIcon aria-hidden /> Clear selection
      </Button>
    </div>
  );
}
