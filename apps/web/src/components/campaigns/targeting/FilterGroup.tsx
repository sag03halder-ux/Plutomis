import { useState, type ReactNode } from "react";
import { ChevronDownIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * A collapsible group of filters: icon, title, the number of filters set inside it, a Clear button when there are any,
 * and the controls underneath. Replaces the accordion inside an accordion: one level, every group shows its own count so a
 * closed group still tells you it is doing something.
 */
export function FilterGroup({
  title,
  icon: Icon,
  count = 0,
  defaultOpen = false,
  onClear,
  children,
  className,
}: {
  title: string;
  icon?: LucideIcon;
  /** Filters set in this group. */
  count?: number;
  defaultOpen?: boolean;
  onClear?: () => void;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={cn("min-w-0 rounded-lg border bg-background", open && "bg-card", className)}>
      <div className="flex items-center gap-1 pr-2">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-10"
          >
            {Icon && (
              <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <Icon className="size-4" />
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
            {count > 0 && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold tabular-nums text-primary-foreground">
                {count}
                <span className="sr-only"> set</span>
              </span>
            )}
            <ChevronDownIcon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} />
          </button>
        </CollapsibleTrigger>
        {onClear && count > 0 && (
          <Button type="button" variant="ghost" size="sm" className="h-8 text-muted-foreground max-sm:h-11" onClick={onClear} aria-label={`Clear ${title}`}>
            Clear
          </Button>
        )}
      </div>
      <CollapsibleContent className="space-y-4 px-3 pb-4 pt-1">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** A labelled control inside a group, with an optional line of help. */
export function FilterField({
  label,
  htmlFor,
  help,
  count,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  help?: ReactNode;
  count?: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={htmlFor} className="text-sm font-medium">
          {label}
        </Label>
        {count !== undefined && count > 0 && <span className="text-xs tabular-nums text-muted-foreground">{count} set</span>}
      </div>
      {children}
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
    </div>
  );
}
