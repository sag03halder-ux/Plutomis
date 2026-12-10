import { cn } from "@/lib/utils";
import { STATUS_CONFIG, type UnifiedStatus } from "@/components/posts/post-model";

export function StatusBadge({ status, className }: { status: UnifiedStatus; className?: string }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.draft;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset",
        cfg.chip,
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", cfg.dot)} />
      {cfg.label}
    </span>
  );
}
