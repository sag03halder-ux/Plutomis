import { BootLoader } from "@/components/brand/BootLoader";
import { useInShell } from "@/components/brand/shell-context";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type PageLoaderSize = "page" | "section";

/**
 * The one loading indicator for sitev2. It picks the right look from where it is, so a page never has to choose:
 *
 * - `size="page"` outside the app shell (the auth check, sign in, public pages): the full-screen BootLoader, the same
 *   screen index.html paints before React starts.
 * - `size="page"` inside the app shell: a page skeleton. The sidebar and header stay put.
 * - `size="section"` (a card, a table, a panel whose page is already on screen): a skeleton block.
 */
export function PageLoader({
  size = "page",
  label,
  className,
}: {
  size?: PageLoaderSize;
  /** Read out to screen readers; defaults to "Loading". */
  label?: string;
  className?: string;
}) {
  const inShell = useInShell();
  if (size === "section") {
    return (
      <div role="status" aria-busy="true" aria-label={label ?? "Loading"} data-testid="section-skeleton" className={cn("w-full", className)}>
        <Skeleton className="min-h-[160px] w-full rounded-xl" />
      </div>
    );
  }
  if (inShell) return <PageSkeleton label={label} className={className} />;
  return <BootLoader label={label} />;
}

export default PageLoader;
