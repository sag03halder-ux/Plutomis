import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** The centred message inside a list card: an icon in a soft tile, a title, one line, an optional action. */
export function AudienceEmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center px-6 py-14 text-center", className)}>
      <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground [&_svg]:size-5">
        {icon}
      </span>
      <h4 className="mt-3 text-base font-semibold">{title}</h4>
      {children && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Skeleton rows the size of the real rows, so the list does not jump when the people arrive. */
export function AudienceRowsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <ul className="divide-y" aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3 md:px-5">
          <Skeleton className="motion-reduce:animate-none size-4 rounded-sm" />
          <Skeleton className="motion-reduce:animate-none size-10 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="motion-reduce:animate-none h-3.5 w-1/3" />
            <Skeleton className="motion-reduce:animate-none h-3 w-1/2" />
          </div>
          <Skeleton className="motion-reduce:animate-none hidden h-5 w-20 rounded-full sm:block" />
        </li>
      ))}
    </ul>
  );
}
