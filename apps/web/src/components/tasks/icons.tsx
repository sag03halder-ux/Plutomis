import { forwardRef } from "react";
import { CircleCheckIcon, CircleXIcon } from "lucide-react";
import type { TaskPriority, TaskStatus } from "@/lib/api/tasks-api";
import { statusLabel } from "@/lib/tasks";
import { cn } from "@/lib/utils";

const STATUS_COLOR: Record<TaskStatus, string> = {
  backlog: "text-slate-400",
  todo: "text-blue-500",
  in_progress: "text-amber-500",
  in_review: "text-violet-500",
  done: "text-emerald-500",
  canceled: "text-slate-400",
};

/** Same chip recipe as the Posts status badge (components/posts/StatusBadge.tsx). */
const STATUS_CHIP: Record<TaskStatus, { dot: string; chip: string }> = {
  backlog: { dot: "bg-slate-400", chip: "bg-slate-500/10 text-slate-700 dark:text-slate-300 ring-slate-500/20" },
  todo: { dot: "bg-blue-500", chip: "bg-blue-500/10 text-blue-700 dark:text-blue-300 ring-blue-500/25" },
  in_progress: { dot: "bg-amber-500", chip: "bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/25" },
  in_review: { dot: "bg-violet-500", chip: "bg-violet-500/10 text-violet-700 dark:text-violet-300 ring-violet-500/25" },
  done: { dot: "bg-emerald-500", chip: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/25" },
  canceled: { dot: "bg-slate-400", chip: "bg-slate-500/10 text-slate-700 dark:text-slate-300 ring-slate-500/20" },
};

export const TaskStatusBadge = forwardRef<HTMLSpanElement, { status: TaskStatus; className?: string } & React.HTMLAttributes<HTMLSpanElement>>(
  function TaskStatusBadge({ status, className, ...rest }, ref) {
    const cfg = STATUS_CHIP[status];
    return (
      <span
        ref={ref}
        {...rest}
        className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", cfg.chip, className)}
      >
        <span className={cn("size-1.5 rounded-full", cfg.dot)} />
        {statusLabel(status)}
      </span>
    );
  },
);

/** Share of the circle that is filled for the in-between states. */
const STATUS_FILL: Partial<Record<TaskStatus, number>> = { in_progress: 0.5, in_review: 0.75 };

function pie(fraction: number, r: number, c: number): string {
  const angle = fraction * Math.PI * 2;
  const x = c + r * Math.sin(angle);
  const y = c - r * Math.cos(angle);
  const large = fraction > 0.5 ? 1 : 0;
  return `M${c} ${c} L${c} ${c - r} A${r} ${r} 0 ${large} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z`;
}

export function StatusIcon({ status, className }: { status: TaskStatus; className?: string }) {
  const color = STATUS_COLOR[status];
  if (status === "done") return <CircleCheckIcon aria-hidden className={cn("size-4 shrink-0", color, className)} />;
  if (status === "canceled") return <CircleXIcon aria-hidden className={cn("size-4 shrink-0", color, className)} />;
  const fill = STATUS_FILL[status];
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={cn("size-4 shrink-0", color, className)} fill="none">
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray={status === "backlog" ? "2.2 2.2" : undefined}
      />
      {fill !== undefined && <path d={pie(fill, 3, 8)} fill="currentColor" />}
    </svg>
  );
}

const PRIORITY_BARS: Record<TaskPriority, number> = { 0: 0, 1: 3, 2: 3, 3: 2, 4: 1 };

export function PriorityIcon({ priority, className }: { priority: TaskPriority; className?: string }) {
  if (priority === 1) {
    return (
      <svg aria-hidden viewBox="0 0 16 16" className={cn("size-4 shrink-0 text-orange-500", className)}>
        <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="currentColor" />
        <rect x="7.25" y="4" width="1.5" height="5" rx="0.75" fill="white" />
        <rect x="7.25" y="10.5" width="1.5" height="1.5" rx="0.75" fill="white" />
      </svg>
    );
  }
  if (priority === 0) {
    return (
      <svg aria-hidden viewBox="0 0 16 16" className={cn("size-4 shrink-0 text-muted-foreground", className)} fill="currentColor">
        <rect x="2" y="7.25" width="3" height="1.5" rx="0.75" />
        <rect x="6.5" y="7.25" width="3" height="1.5" rx="0.75" />
        <rect x="11" y="7.25" width="3" height="1.5" rx="0.75" />
      </svg>
    );
  }
  const active = PRIORITY_BARS[priority];
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={cn("size-4 shrink-0", className)}>
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2 + i * 4.5}
          y={10 - i * 3}
          width="3"
          height={4 + i * 3}
          rx="0.75"
          className={i < active ? "fill-foreground/80" : "fill-muted-foreground/30"}
        />
      ))}
    </svg>
  );
}
