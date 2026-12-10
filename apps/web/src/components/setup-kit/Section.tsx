import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A setup section: a bordered card with a title, a one line hint and the fields. The look of the Content Automation setup page, shared by every
 * setup screen (Business profile, Content automation, the bot's profile section). `actions` sits at the right of the title row (a switch, a link),
 * `badge` next to the title (who created it, where it comes from).
 */
export function Section({
  title,
  hint,
  actions,
  badge,
  id,
  className,
  children,
}: {
  title: string;
  hint?: ReactNode;
  actions?: ReactNode;
  badge?: ReactNode;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={cn("space-y-4 rounded-xl border bg-card p-5", className)} aria-labelledby={id ? `${id}-title` : undefined}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-0.5">
          <h2 id={id ? `${id}-title` : undefined} className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {title}
            {badge}
          </h2>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
