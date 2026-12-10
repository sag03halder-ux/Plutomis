import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * A labelled field: small muted label, the control, an optional hint under it and an error line. `badge` goes after the label (for example the
 * "Inherited from your Business Profile" badge). `id` ties the label to the control.
 */
export function Field({
  id,
  label,
  hint,
  error,
  badge,
  className,
  children,
}: {
  id?: string;
  label: string;
  hint?: ReactNode;
  error?: string | null;
  badge?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id} className="text-xs text-muted-foreground">
          {label}
        </Label>
        {badge}
      </div>
      {children}
      {hint && !error && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
