import { Lock } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { isUnavailable } from "./raise-errors";

/** A failed load is never shown as an empty list: the funding suite being off is a calm message, any other failure says so and offers Retry. */
export function RaiseError({ error, what, onRetry }: { error: unknown; what: string; onRetry: () => void }) {
  if (isUnavailable(error)) {
    return <EmptyState icon={Lock} title="Funding is not switched on for this workspace" description="Ask the Plutomis team to turn on the Funding suite for your workspace." className="rounded-xl py-16" />;
  }
  return (
    <InlineNotice tone="danger" title={`Could not load ${what}`} action={<Button variant="outline" size="sm" onClick={onRetry} className="max-sm:h-11">Retry</Button>}>
      {error instanceof Error ? error.message : "Something went wrong. Try again."}
    </InlineNotice>
  );
}

export function CardsSkeleton({ label, count = 3 }: { label: string; count?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2 rounded-xl border bg-card p-4"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-4/5" /></div>
      ))}
    </div>
  );
}
