import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * The loading state of a whole page INSIDE the app shell: a title line, a row of tiles and a content block, in the
 * shape most pages have. The sidebar and header stay where they are, so nothing jumps when the real page arrives.
 */
export function PageSkeleton({ label = "Loading", className }: { label?: string; className?: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} data-testid="page-skeleton" className={cn("mx-auto flex w-full max-w-5xl flex-col gap-6", className)}>
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Skeleton className="h-20 rounded-xl" />
        <Skeleton className="h-20 rounded-xl" />
        <Skeleton className="h-20 rounded-xl" />
      </div>
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}

export default PageSkeleton;
