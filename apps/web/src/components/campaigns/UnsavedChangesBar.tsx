"use client";

/**
 * Sticky bar at the bottom of the campaign page (the same card look as the design system's SaveBar, which has no room for what changed). It replaces the floating "Save Changes" button: it shows only when something the
 * page-level save would persist has changed, says what changed, and offers Discard and Save. Setup (draft) campaigns use the same
 * bar for their step buttons (Save and next, Start campaign).
 */
import { Loader2 } from "lucide-react";
import { PinnedBar } from "./PinnedBar";
import { Button } from "@/components/ui/button";

export function UnsavedChangesBar({
  changes,
  isSaving,
  onSave,
  onDiscard,
}: {
  changes: string[];
  isSaving: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  if (changes.length === 0) return null;
  return (
    <PinnedBar>
      <div role="region" aria-label="Unsaved changes" className="rounded-xl border bg-card px-4 py-3 shadow-lg ring-1 ring-black/5 dark:ring-white/5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex min-w-0 flex-1 basis-60 items-start gap-2.5 text-sm">
            <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-warning" />
            <span>
              <span className="font-medium">Unsaved changes</span>
              <span className="text-muted-foreground"> to {changes.join(", ")}. They apply to leads not yet contacted.</span>
            </span>
          </p>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Button variant="ghost" onClick={onDiscard} disabled={isSaving} className="h-11 flex-1 sm:h-9 sm:flex-none">
              Discard
            </Button>
            <Button onClick={onSave} disabled={isSaving} className="h-11 flex-1 sm:h-9 sm:flex-none">
              {isSaving ? (
                <>
                  <Loader2 className="size-4 animate-spin" /> Saving...
                </>
              ) : (
                "Save changes"
              )}
            </Button>
          </div>
        </div>
      </div>
    </PinnedBar>
  );
}

/** The step bar of a draft campaign on its setup tabs: the same place, the same look. */
export function SetupStepBar({ isSaving, onNext, onStart, atPreview, startBlockedBy }: { isSaving: boolean; onNext: () => void; onStart: () => void; atPreview: boolean; startBlockedBy: string[] }) {
  return (
    <PinnedBar>
      <div role="region" aria-label="Setup steps" className="rounded-xl border bg-card px-4 py-3 shadow-lg ring-1 ring-black/5 dark:ring-white/5">
        <div className="flex flex-wrap items-center justify-end gap-3">
          {atPreview && startBlockedBy.length > 0 && <p className="mr-auto min-w-0 flex-1 basis-60 text-sm text-muted-foreground">Start is waiting for: {startBlockedBy.join(", ")}.</p>}
          {atPreview ? (
            <Button onClick={onStart} disabled={isSaving} className="h-11 w-full sm:h-9 sm:w-auto">
              {isSaving ? (
                <>
                  <Loader2 className="size-4 animate-spin" /> Starting...
                </>
              ) : (
                "Start campaign"
              )}
            </Button>
          ) : (
            <Button onClick={onNext} disabled={isSaving} className="h-11 w-full sm:h-9 sm:w-auto">
              Save &amp; next
            </Button>
          )}
        </div>
      </div>
    </PinnedBar>
  );
}
