import type { ReactNode } from "react";
import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * One numbered section of a targeting screen: a number (a check once it is done), a title, one line of help, an optional
 * status or action on the right, and the content under a divider. Border only, same family as `ds/SectionCard`.
 */
export function SetupStep({
  step,
  title,
  description,
  done = false,
  aside,
  children,
  className,
  bodyClassName,
  id,
}: {
  step?: number;
  title: string;
  description?: ReactNode;
  done?: boolean;
  /** A StatusBadge, a count or a button, right aligned. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("min-w-0 rounded-xl border bg-card text-card-foreground", className)}>
      <header className="flex items-start gap-3 p-4 md:px-5">
        {(step !== undefined || done) && (
          <span
            aria-hidden
            className={cn(
              "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums transition-colors",
              done ? "bg-success text-white" : "bg-primary/10 text-primary",
            )}
          >
            {done ? <CheckIcon className="size-3.5" /> : step}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h3 id={headingId} className="text-base font-semibold leading-6">
            {title}
          </h3>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {aside && <div className="flex shrink-0 items-center gap-2">{aside}</div>}
      </header>
      <div className={cn("border-t p-4 md:p-5", bodyClassName)}>{children}</div>
    </section>
  );
}
