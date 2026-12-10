import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "./Field";
import { ProvenanceBadge } from "./ProvenanceBadge";

/**
 * One field that normally follows a shared source (the Business Profile) with a per-field "different here" override.
 *   not overridden: the inherited value read-only, an "Inherited from ..." badge, a link to edit the source and a "Make it different here" button
 *   overridden:     the editor, a "Different here" badge and "Use the profile's value" to go back (the override is dropped)
 * The caller owns the value: it passes what the inherited state shows (`inherited`), the editor (`editor`) and the two handlers.
 */
export function OverrideControl({
  label,
  hint,
  overridden,
  inherited,
  editor,
  onOverride,
  onReset,
  canEdit = true,
  from = "your Business Profile",
  editHref = "/settings?tab=business-profile",
  editLabel = "Edit in Business profile",
  id,
  error,
}: {
  label: string;
  hint?: ReactNode;
  overridden: boolean;
  inherited: ReactNode;
  editor: ReactNode;
  onOverride: () => void;
  onReset: () => void;
  canEdit?: boolean;
  from?: string;
  editHref?: string;
  editLabel?: string;
  id?: string;
  error?: string | null;
}) {
  if (overridden) {
    return (
      <Field
        id={id}
        label={label}
        hint={hint}
        error={error}
        badge={
          <>
            <ProvenanceBadge kind="overridden" />
            {canEdit && (
              <Button type="button" variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs" onClick={onReset}>
                <RotateCcwIcon className="size-3" aria-hidden />
                Use the profile's value
              </Button>
            )}
          </>
        }
      >
        {editor}
      </Field>
    );
  }
  return (
    <Field id={id} label={label} hint={hint} error={error} badge={<ProvenanceBadge kind="inherited" from={from} />}>
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-dashed bg-muted/30 px-3 py-2.5">
        <div className="min-w-0 flex-1 basis-[14rem] text-sm">{inherited}</div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
          <Button asChild variant="link" size="sm" className="h-8 px-1">
            <Link to={editHref}>{editLabel}</Link>
          </Button>
          {canEdit && (
            <Button type="button" variant="outline" size="sm" onClick={onOverride}>
              Make it different here
            </Button>
          )}
        </div>
      </div>
    </Field>
  );
}
