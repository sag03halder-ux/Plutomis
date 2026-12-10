"use client";

/**
 * The sequence as a timeline: a rail down the left with one node per step, a card per step to the right. A node says
 * state with colour and the card says it with a word (On, Off, Always on, Needs Premium).
 */
import type { ComponentType, ReactNode } from "react";
import { StatusBadge } from "@/components/ds/StatusBadge";
import type { Tone } from "@/components/ds/tone";
import { cn } from "@/lib/utils";
import type { StepStatus } from "./flow-model";

const STATUS: Record<StepStatus, { label: string; tone: Tone }> = {
  on: { label: "On", tone: "success" },
  off: { label: "Off", tone: "neutral" },
  always: { label: "Always on", tone: "success" },
  locked: { label: "Needs Premium", tone: "warning" },
};

export function StepTimeline({ children, label = "Campaign steps" }: { children: ReactNode; label?: string }) {
  return (
    <ol aria-label={label} className="m-0 list-none p-0">
      {children}
    </ol>
  );
}

export function StepCard({
  id,
  position,
  icon: Icon,
  title,
  description,
  status,
  isLast,
  controls,
  children,
}: {
  id: string;
  position: number;
  icon: ComponentType<{ className?: string }>;
  title: string;
  description: string;
  status: StepStatus;
  isLast: boolean;
  /** Configure button and switch. */
  controls?: ReactNode;
  children?: ReactNode;
}) {
  const s = STATUS[status];
  const bubble =
    status === "locked"
      ? "border-warning/40 bg-warning-bg text-warning-fg"
      : status === "off"
        ? "border-border bg-muted text-muted-foreground"
        : "border-primary/30 bg-primary/10 text-primary";
  return (
    <li data-testid={`step-${id}`} className="flex gap-3 sm:gap-4">
      <div className="flex w-9 shrink-0 flex-col items-center sm:w-10" aria-hidden>
        <span className={cn("flex size-9 items-center justify-center rounded-full border transition-colors motion-reduce:transition-none sm:size-10", bubble)}>
          <Icon className="size-4 sm:size-[18px]" />
        </span>
        {!isLast && <span className={cn("mt-1 w-px flex-1 rounded-full", status === "off" ? "bg-border" : "bg-primary/25")} />}
      </div>
      <div className={cn("min-w-0 flex-1", !isLast && "pb-4 sm:pb-5")}>
        <div
          className={cn(
            "rounded-xl border bg-card p-4 shadow-sm transition-colors motion-reduce:transition-none sm:p-5",
            status === "locked" && "border-warning/40",
            status === "off" && "bg-card/60",
          )}
        >
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
            <div className="min-w-0 flex-1 basis-44">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Step {position}</p>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3 className="text-base font-semibold leading-6 text-foreground">{title}</h3>
                <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
              </div>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">{description}</p>
            </div>
            {controls && <div className="ml-auto flex shrink-0 items-center gap-2">{controls}</div>}
          </div>
          {children}
        </div>
      </div>
    </li>
  );
}
