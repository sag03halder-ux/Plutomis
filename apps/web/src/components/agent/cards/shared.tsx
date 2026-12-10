import { cn } from "@/lib/utils";

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export function Card({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card", className)}>
      {title && <div className="border-b px-4 py-2.5 text-xs font-medium text-muted-foreground">{title}</div>}
      {children}
    </div>
  );
}

export function Chip({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "add" | "remove" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-2 py-0.5 text-xs",
        tone === "muted" && "bg-muted text-foreground",
        tone === "add" && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        tone === "remove" && "bg-red-500/10 text-red-700 line-through dark:text-red-300",
      )}
    >
      {children}
    </span>
  );
}

export function SignalChip({ score }: { score: number | null }) {
  const tone = (score ?? 0) >= 75 ? "bg-emerald-500/10 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300"
    : (score ?? 0) >= 50 ? "bg-amber-500/10 text-amber-700 ring-amber-500/30 dark:text-amber-300"
    : "bg-muted text-muted-foreground ring-border";
  return (
    <span className={cn("flex size-10 shrink-0 flex-col items-center justify-center rounded-lg ring-1 ring-inset", tone)} title="Signal strength">
      <span className="text-sm font-semibold leading-none tabular-nums">{score ?? "–"}</span>
      <span className="mt-0.5 text-[8px] uppercase tracking-wide opacity-70">signal</span>
    </span>
  );
}

const SENTIMENT_DOT: Record<string, string> = { positive: "bg-emerald-500", negative: "bg-red-500", neutral: "bg-slate-400" };
export function Sentiment({ value }: { value: string | null }) {
  if (!value) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs capitalize text-muted-foreground">
      <span className={cn("size-1.5 rounded-full", SENTIMENT_DOT[value] ?? "bg-slate-400")} />
      {value}
    </span>
  );
}

export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export function formatDays(days: number[]): string {
  const d = [...days].sort((a, b) => a - b);
  if (d.length === 7) return "Every day";
  const consecutive = d.every((n, i) => i === 0 || n === d[i - 1] + 1);
  return consecutive && d.length > 2 ? `${DAY_NAMES[d[0] - 1]} to ${DAY_NAMES[d[d.length - 1] - 1]}` : d.map((n) => DAY_NAMES[n - 1]).join(", ");
}
