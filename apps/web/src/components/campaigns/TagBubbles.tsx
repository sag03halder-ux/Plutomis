"use client";

import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface TagBubblesProps {
  tags: string[];
  onRemove?: (tag: string) => void;
  size?: "sm" | "md";
}

// Token colours so every tag reads in both themes.
const COLOR_PALETTE = [
  "bg-info-bg text-info-fg border-info/30",
  "bg-success-bg text-success-fg border-success/30",
  "bg-warning-bg text-warning-fg border-warning/40",
  "bg-danger-bg text-danger-fg border-danger/30",
  "bg-primary/10 text-primary border-primary/30",
  "bg-neutral-bg text-neutral-fg border-border",
];

function getTagColor(tag: string, index: number): string {
  // Deterministic color based on tag string
  const hash = tag.split("").reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return COLOR_PALETTE[(hash + index) % COLOR_PALETTE.length];
}

export function TagBubbles({ tags, onRemove, size = "md" }: TagBubblesProps) {
  if (!tags.length) return null;

  return (
    <div className="flex flex-wrap gap-1.5">
      {tags.map((tag, index) => (
        <span
          key={`${tag}-${index}`}
          className={cn(
            "inline-flex items-center gap-1 rounded-full border font-medium",
            "transition-colors duration-200",
            getTagColor(tag, index),
            size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs",
          )}
        >
          {tag}
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(tag)}
              className={cn(
                "ml-0.5 rounded-full hover:opacity-70 transition-opacity",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                "flex items-center justify-center",
                size === "sm" ? "w-3.5 h-3.5" : "w-4 h-4",
              )}
              aria-label={`Remove ${tag}`}
            >
              <X className={size === "sm" ? "w-2.5 h-2.5" : "w-3 h-3"} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}
