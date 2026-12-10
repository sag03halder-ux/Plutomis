import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Tag } from "@/lib/api/crm-api";

/** Tag colours reuse the hues the app already uses for status chips (see posts/post-model.ts). */
export const TAG_COLORS: Record<string, { label: string; dot: string; chip: string }> = {
  slate: { label: "Grey", dot: "bg-slate-400", chip: "bg-slate-500/10 text-slate-700 dark:text-slate-300 ring-slate-500/20" },
  blue: { label: "Blue", dot: "bg-blue-500", chip: "bg-blue-500/10 text-blue-700 dark:text-blue-300 ring-blue-500/25" },
  emerald: { label: "Green", dot: "bg-emerald-500", chip: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/25" },
  amber: { label: "Amber", dot: "bg-amber-500", chip: "bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/25" },
  violet: { label: "Violet", dot: "bg-violet-500", chip: "bg-violet-500/10 text-violet-700 dark:text-violet-300 ring-violet-500/25" },
  red: { label: "Red", dot: "bg-red-500", chip: "bg-red-500/10 text-red-700 dark:text-red-300 ring-red-500/25" },
};

export const colorOf = (color: string | null | undefined) => TAG_COLORS[color ?? ""] ?? TAG_COLORS.slate!;

export function TagChip({ tag, onRemove, className }: { tag: Pick<Tag, "id" | "name" | "color">; onRemove?: () => void; className?: string }) {
  const c = colorOf(tag.color);
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", c.chip, className)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", c.dot)} />
      <span className="truncate">{tag.name}</span>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remove tag ${tag.name}`} className="-mr-1 rounded-full p-0.5 hover:bg-foreground/10">
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}
