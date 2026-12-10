import { Link } from "react-router-dom";
import { CheckIcon, ClockIcon } from "lucide-react";
import type { Guide } from "@/content/guides/types";
import { cn } from "@/lib/utils";
import { GUIDE_ICONS } from "./icons";

/** A topic card: icon, title, one line and the reading time. A guide the person already read shows a small tick. */
export function GuideCard({ guide, read, className }: { guide: Guide; read?: boolean; className?: string }) {
  const Icon = GUIDE_ICONS[guide.icon];
  return (
    <Link
      to={`/guides/${guide.slug}`}
      className={cn(
        "group flex h-full flex-col gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-primary/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="size-[18px]" /></span>
        {read && (
          <span className="inline-flex h-5 items-center gap-1 rounded-full bg-success-bg px-2 text-[11px] font-medium text-success-fg"><CheckIcon aria-hidden className="size-3" />Read</span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold leading-snug group-hover:text-primary">{guide.title}</h3>
        <p className="mt-1 line-clamp-2 text-sm leading-snug text-muted-foreground">{guide.summary}</p>
      </div>
      <p className="flex items-center gap-1 text-xs text-muted-foreground"><ClockIcon aria-hidden className="size-3" />{guide.minutes} min read</p>
    </Link>
  );
}
