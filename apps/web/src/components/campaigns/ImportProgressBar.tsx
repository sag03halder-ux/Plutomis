"use client";

import { motion, useReducedMotion } from "motion/react";
import { CheckCircle2, XCircle, Loader2, Clock } from "lucide-react";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { toneSolid, type Tone } from "@/components/ds/tone";
import { cn } from "@/lib/utils";

export type ImportStatus = "pending" | "in_progress" | "completed" | "failed";

export interface ImportProgressBarProps {
  progress: number; // 0–100
  total: number;
  imported: number;
  status: ImportStatus;
}

const STATUS_CONFIG: Record<ImportStatus, { label: string; tone: Tone; Icon: typeof Clock }> = {
  pending: { label: "Waiting to start", tone: "neutral", Icon: Clock },
  in_progress: { label: "Importing leads", tone: "info", Icon: Loader2 },
  completed: { label: "Import complete", tone: "success", Icon: CheckCircle2 },
  failed: { label: "Import failed", tone: "danger", Icon: XCircle },
};

export function ImportProgressBar({ progress, total, imported, status }: ImportProgressBarProps) {
  const config = STATUS_CONFIG[status];
  const reduceMotion = useReducedMotion();
  const clamped = Math.min(100, Math.max(0, progress));

  return (
    <div className="w-full space-y-3 rounded-lg border bg-card p-3 md:p-4" aria-live="polite">
      {/* Header row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <config.Icon aria-hidden className={cn("size-4", status === "in_progress" && "animate-spin motion-reduce:animate-none")} />
          <span>{config.label}</span>
        </div>
        <StatusBadge tone={config.tone}>{config.label}</StatusBadge>
      </div>

      {/* Progress bar */}
      <div>
        <div
          className="h-2.5 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label="Import progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(clamped)}
        >
          <motion.div
            className={cn("h-full rounded-full", toneSolid[config.tone])}
            initial={reduceMotion ? false : { width: 0 }}
            animate={{ width: `${clamped}%` }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.6, ease: "easeOut" }}
          />
        </div>
        <div className="mt-1.5 flex justify-between gap-3">
          <span className="text-xs tabular-nums text-muted-foreground">
            {imported.toLocaleString()} of {total.toLocaleString()} leads imported
          </span>
          <span className="text-xs font-semibold tabular-nums text-muted-foreground">{Math.round(progress)}%</span>
        </div>
      </div>

      {/* Status summary */}
      {status === "failed" && (
        <p className="text-xs text-danger-fg">Some leads could not be imported. Please check your CSV file and try again.</p>
      )}
      {status === "completed" && (
        <p className="text-xs text-success-fg">All {total.toLocaleString()} leads imported successfully.</p>
      )}
    </div>
  );
}
