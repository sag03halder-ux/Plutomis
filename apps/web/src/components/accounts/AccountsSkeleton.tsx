import { Skeleton } from "@/components/ui/skeleton";

/** Cards shaped like the real ones, so nothing jumps when the accounts arrive. */
export function AccountsSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div role="status" aria-label="Loading accounts" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col gap-4 rounded-lg border bg-card p-4 md:p-5">
          <div className="flex items-start gap-3">
            <Skeleton className="size-11 rounded-full" />
            <div className="flex-1 space-y-2 pt-0.5">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3.5 w-1/2" />
            </div>
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
          <Skeleton className="h-3 w-1/3" />
          <div className="flex items-center gap-2 border-t pt-3">
            <Skeleton className="h-9 flex-1" />
            <Skeleton className="h-9 w-20" />
            <Skeleton className="size-9" />
          </div>
        </div>
      ))}
      <span className="sr-only">Loading accounts</span>
    </div>
  );
}
