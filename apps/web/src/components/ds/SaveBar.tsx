"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Sticky bar at the bottom of the content area that appears only when a form has unsaved edits: "Unsaved changes",
 * Discard (ghost), Save changes (primary). Switches that change live behaviour (turn automation on, pause) apply at
 * once and are not part of it.
 */
export function SaveBar({ dirty, saving = false, onSave, onDiscard, saveLabel = "Save changes", className }: { dirty: boolean; saving?: boolean; onSave: () => void; onDiscard: () => void; saveLabel?: string; className?: string }) {
  if (!dirty) return null;
  return (
    <div role="region" aria-label="Unsaved changes" className={cn("sticky bottom-0 z-20 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 shadow-md", className)}>
      <p className="text-sm font-medium">Unsaved changes</p>
      <div className="flex items-center gap-2">
        <Button variant="ghost" onClick={onDiscard} disabled={saving}>
          Discard
        </Button>
        <Button onClick={onSave} disabled={saving}>
          {saving ? "Saving..." : saveLabel}
        </Button>
      </div>
    </div>
  );
}
