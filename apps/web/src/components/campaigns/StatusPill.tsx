/**
 * The status pill used by campaigns, reason chips and the Engagement strip. It is the design system's StatusBadge
 * (components/ds) with a tooltip and truncation; the tones and their meaning come from there.
 */
import { StatusBadge } from "@/components/ds/StatusBadge";
import type { Tone } from "@/components/ds/tone";
import { cn } from "@/lib/utils";

export type { Tone };

export function StatusPill({ tone, children, className, title }: { tone: Tone; children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className="inline-flex max-w-full">
      <StatusBadge tone={tone} className={cn("max-w-full", className)}>
        <span className="truncate">{children}</span>
      </StatusBadge>
    </span>
  );
}
