import { Link } from "react-router-dom";
import { BookOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { guideBySlug } from "@/content/guides";
import { cn } from "@/lib/utils";

/**
 * The small "Guide" link in a page header. It points at one guide by its slug and reads the title from the guide data, so the label and the
 * address cannot drift apart. An unknown slug renders nothing rather than a dead link. `variant="icon"` is for crowded headers.
 */
export function GuideLink({ slug, variant = "text", className }: { slug: string; variant?: "text" | "icon"; className?: string }) {
  const guide = guideBySlug(slug);
  if (!guide) return null;
  const to = `/guides/${guide.slug}`;
  const label = `Guide: ${guide.title}`;
  if (variant === "icon") {
    return (
      <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild variant="ghost" size="icon" className={cn("size-8 text-muted-foreground hover:text-foreground", className)}>
            <Link to={to} aria-label={label} data-testid="guide-link"><BookOpenIcon /></Link>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      </TooltipProvider>
    );
  }
  return (
    <Button asChild variant="ghost" size="sm" className={cn("text-muted-foreground hover:text-foreground", className)}>
      <Link to={to} aria-label={label} title={label} data-testid="guide-link"><BookOpenIcon /> Guide</Link>
    </Button>
  );
}
