import type { ChangeEvent, ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/** A labelled number box for "how many people to import", with the cap said out loud. The caller owns the value and the clamping. */
export function ImportCountField({
  id,
  label = "How many to import",
  value,
  onChange,
  max,
  min = 1,
  help,
  disabled,
  className,
}: {
  id: string;
  label?: string;
  value: string | number;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  max: number;
  min?: number;
  help?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id} className="text-sm font-medium">
        {label}
      </Label>
      <Input id={id} type="number" inputMode="numeric" min={min} max={max} value={value} onChange={onChange} disabled={disabled} className="h-10 tabular-nums max-sm:h-11" />
      <p className="text-xs text-muted-foreground">{help ?? `Between ${min} and ${max.toLocaleString("en-US")}.`}</p>
    </div>
  );
}
