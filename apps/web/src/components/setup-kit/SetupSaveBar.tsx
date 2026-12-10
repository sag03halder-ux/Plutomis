"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PinnedBar } from "@/components/campaigns/PinnedBar";

/**
 * The save bar of a setup page. `position: sticky` does not work in the shell (the document scrolls, not <main>), so the bar is a PinnedBar: fixed
 * over the page's content column, with a spacer that keeps the last section clear of it (the same approach as the campaign pages).
 *   alwaysShow  the bar stays and says "Everything is saved." when clean (the Content Automation setup); otherwise it appears only with unsaved edits
 */
export function SetupSaveBar({
  dirty,
  saving = false,
  onSave,
  onDiscard,
  message,
  cleanMessage = "Everything is saved.",
  saveLabel = "Save changes",
  alwaysShow = false,
  saveDisabled,
  extra,
}: {
  dirty: boolean;
  saving?: boolean;
  onSave: () => void;
  onDiscard?: () => void;
  /** replaces "You have unsaved changes." */
  message?: ReactNode;
  cleanMessage?: ReactNode;
  saveLabel?: string;
  alwaysShow?: boolean;
  saveDisabled?: boolean;
  extra?: ReactNode;
}) {
  return (
    <PinnedBar show={alwaysShow || dirty}>
      <div role="region" aria-label={dirty ? "Unsaved changes" : "Saved"} className="rounded-lg border bg-card px-4 py-3 shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 text-sm text-muted-foreground">{dirty ? message ?? "You have unsaved changes." : cleanMessage}</p>
          <div className="flex items-center gap-2">
            {extra}
            {dirty && onDiscard && (
              <Button type="button" variant="ghost" onClick={onDiscard} disabled={saving}>
                Discard
              </Button>
            )}
            <Button type="button" onClick={onSave} disabled={saveDisabled ?? (!dirty || saving)}>
              {saving && <Loader2 className="animate-spin" />}
              {saveLabel}
            </Button>
          </div>
        </div>
      </div>
    </PinnedBar>
  );
}
