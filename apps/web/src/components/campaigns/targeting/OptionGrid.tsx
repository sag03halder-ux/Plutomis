import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

export interface Option {
  value: string;
  label: string;
}

/**
 * A group of checkbox options drawn as a wrapping grid of selectable tiles (headcount, seniority, languages). Each tile is
 * a real checkbox with its own label; a checked tile has a tint, a border and a tick, so colour is never the only signal.
 */
export function OptionGrid({
  legend,
  options,
  value,
  onToggle,
  idPrefix,
  columns = "sm:grid-cols-2",
  disabled = false,
  className,
}: {
  legend: string;
  options: Option[];
  value: string[];
  onToggle: (value: string, checked: boolean) => void;
  /** Keeps the element ids stable and unique when two grids sit on one page. */
  idPrefix?: string;
  columns?: string;
  disabled?: boolean;
  className?: string;
}) {
  const auto = useId();
  const prefix = idPrefix ?? auto;
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="sr-only">{legend}</legend>
      <div className={cn("grid grid-cols-1 gap-1.5", columns)}>
        {options.map((o) => {
          const id = `${prefix}-${o.value}`;
          const checked = value.includes(o.value);
          return (
            <label
              key={o.value}
              htmlFor={id}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md border px-3 text-sm transition-colors sm:min-h-9",
                "hover:bg-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                checked && "border-primary/40 bg-primary/5 font-medium",
                disabled && "cursor-not-allowed opacity-60",
              )}
            >
              <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(c) => onToggle(o.value, c === true)} />
              <span className="min-w-0 truncate">{o.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
