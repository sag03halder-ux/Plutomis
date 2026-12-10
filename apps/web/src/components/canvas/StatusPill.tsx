import { cn } from "@/lib/utils";
import type { CardTone } from "@/lib/api/canvas-api";

/** Same tinted pill as the Posts status badge, driven by the tone the server derives from the record's status. */
const TONES: Record<CardTone, { dot: string; chip: string }> = {
  green: { dot: "bg-emerald-500", chip: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/25" },
  amber: { dot: "bg-amber-500", chip: "bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/25" },
  red: { dot: "bg-red-500", chip: "bg-red-500/10 text-red-700 dark:text-red-300 ring-red-500/25" },
  blue: { dot: "bg-blue-500", chip: "bg-blue-500/10 text-blue-700 dark:text-blue-300 ring-blue-500/25" },
  slate: { dot: "bg-slate-400", chip: "bg-slate-500/10 text-slate-700 dark:text-slate-300 ring-slate-500/20" },
};

export function humanizeStatus(status: string): string {
  const s = status.replace(/_/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function StatusPill({ status, tone, className }: { status: string; tone: CardTone | null; className?: string }) {
  const t = TONES[tone ?? "slate"];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset", t.chip, className)}>
      <span className={cn("size-1.5 rounded-full", t.dot)} />
      {humanizeStatus(status)}
    </span>
  );
}
