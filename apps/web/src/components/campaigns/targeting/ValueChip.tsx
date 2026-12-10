import type { ReactNode } from "react";
import { ChevronDownIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export type ChipTone = "include" | "exclude" | "neutral";

const SURFACE: Record<ChipTone, string> = {
  include: "border-success/30 bg-success-bg text-success-fg",
  exclude: "border-danger/30 bg-danger-bg text-danger-fg",
  neutral: "border-border bg-muted text-foreground",
};

const WORD: Record<ChipTone, string> = { include: "Include", exclude: "Exclude", neutral: "" };

/**
 * A chosen value: "Acme" with a plus (included) or a minus (excluded), a remove button with its own name, and, when
 * `onToggleTone` is given, a small menu to flip include and exclude. The tone is carried by the icon and by the words
 * in the accessible name, not by colour alone.
 */
export function ValueChip({
  label,
  tone = "neutral",
  onRemove,
  onToggleTone,
  menuItems,
  prefix,
  disabled = false,
  className,
}: {
  label: string;
  tone?: ChipTone;
  onRemove?: () => void;
  /** Flip between include and exclude; shows the options menu. */
  onToggleTone?: () => void;
  /** Your own menu items (DropdownMenuItem) instead of the include/exclude switch; also shows the options menu. */
  menuItems?: ReactNode;
  /** Small text in front of the label ("Seniority:"), muted. */
  prefix?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const word = WORD[tone];
  const spoken = word ? `${word}: ${label}` : label;
  const Icon = tone === "include" ? PlusIcon : tone === "exclude" ? MinusIcon : null;
  return (
    <span
      className={cn(
        "inline-flex min-h-7 max-w-full items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs font-medium",
        SURFACE[tone],
        disabled && "opacity-60",
        className,
      )}
    >
      {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
      <span className="sr-only">{word ? `${word}: ` : ""}</span>
      {prefix && <span className="shrink-0 opacity-70">{prefix}</span>}
      <span className="min-w-0 truncate" title={label}>
        {label}
      </span>
      {(onToggleTone || menuItems) && !disabled && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Options for ${spoken}`}
              className="flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:size-8"
            >
              <ChevronDownIcon aria-hidden className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {menuItems ?? (
              <>
                <DropdownMenuItem onSelect={onToggleTone}>
                  {tone === "include" ? <MinusIcon aria-hidden /> : <PlusIcon aria-hidden />}
                  {tone === "include" ? "Change to Exclude" : "Change to Include"}
                </DropdownMenuItem>
                {onRemove && (
                  <DropdownMenuItem onSelect={onRemove} className="text-destructive focus:text-destructive">
                    <XIcon aria-hidden /> Remove
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {onRemove && !disabled && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${spoken}`}
          className="flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:size-8"
        >
          <XIcon aria-hidden className="size-3" />
        </button>
      )}
    </span>
  );
}
