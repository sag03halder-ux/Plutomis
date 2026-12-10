import { CheckIcon, ChevronDown } from "lucide-react";
import { StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { STAGES, type Stage } from "@/lib/api/career-api";
import { cn } from "@/lib/utils";
import { STAGE_LABEL, STAGE_TONE } from "./career-format";

/**
 * The stage of a card as a menu: on the board it is a small "Move" button, on the card page it shows the stage itself. Keyboard friendly (a menu, not a
 * drag). A viewer sees the stage and no menu.
 */
export function StageSelect({
  stage,
  title,
  onChange,
  disabled,
  variant = "badge",
  className,
}: {
  stage: Stage;
  /** what is being moved, for the accessible name ("Move Product designer at Acme to another stage") */
  title: string;
  onChange: (next: Stage) => void;
  disabled?: boolean;
  variant?: "badge" | "move";
  className?: string;
}) {
  if (disabled) return <StatusBadge tone={STAGE_TONE[stage]} className={className}>{STAGE_LABEL[stage]}</StatusBadge>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {variant === "move" ? (
          <Button variant="ghost" size="sm" className={cn("h-7 shrink-0 gap-1 px-2 text-xs max-sm:h-11", className)} aria-label={`Move ${title} to another stage`}>
            Move <ChevronDown className="size-3" aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" size="sm" className={cn("h-9 gap-2 max-sm:h-11", className)} aria-label={`Stage: ${STAGE_LABEL[stage]}. Change the stage of ${title}`}>
            <StatusBadge tone={STAGE_TONE[stage]} dot>{STAGE_LABEL[stage]}</StatusBadge>
            <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Move to</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {STAGES.map((s) => (
          <DropdownMenuItem key={s} disabled={s === stage} onSelect={() => s !== stage && onChange(s)}>
            <span className="flex-1">{STAGE_LABEL[s]}</span>
            {s === stage && <CheckIcon className="size-4" aria-hidden />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
