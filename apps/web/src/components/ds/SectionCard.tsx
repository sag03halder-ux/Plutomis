import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A bordered section: title row (title left, one action or a range switch right), content, optional footer note.
 * Border only, no shadow, no accent bar. Do not put a bordered table inside it: a table with `flush` sits flush.
 */
export function SectionCard({
  title,
  description,
  actions,
  footer,
  flush = false,
  as: Heading = "h2",
  className,
  contentClassName,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  /** No padding around the content (tables, lists that draw their own rows). */
  flush?: boolean;
  as?: "h2" | "h3";
  className?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("min-w-0 rounded-lg border bg-card text-card-foreground", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-4 pb-0 md:px-5 md:pt-5">
          <div className="min-w-0">
            {title && <Heading className="text-base font-semibold leading-6">{title}</Heading>}
            {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn(flush ? "mt-3" : "p-4 md:p-5", title || actions ? (flush ? "" : "pt-3 md:pt-3") : "", contentClassName)}>{children}</div>
      {footer && <div className="border-t px-4 py-3 text-sm text-muted-foreground md:px-5">{footer}</div>}
    </section>
  );
}
