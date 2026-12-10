import { cn } from "@/lib/utils";
import { PlatformMark } from "@/components/brand/PlatformMark";

/**
 * The "Powered by Plutomis" mark. Plutomis Community requires it in the app's sidebar, in emails and on public booking
 * pages (Plutomis Community License 1.0, Notices). Do not remove or hide it.
 */
export function PoweredByPlutomis({ className, withMark = true }: { className?: string; withMark?: boolean }) {
  return (
    <a
      href="https://plutomis.com"
      target="_blank"
      rel="noopener noreferrer"
      data-testid="powered-by-plutomis"
      className={cn("inline-flex items-center justify-center gap-1.5 text-xs text-muted-foreground hover:text-foreground", className)}
    >
      {withMark && <PlatformMark className="size-4" />}
      Powered by Plutomis
    </a>
  );
}
