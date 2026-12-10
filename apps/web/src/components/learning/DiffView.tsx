import { PlusIcon, MinusIcon } from "lucide-react";
import type { DiffLine } from "@/lib/api/learning-api";
import { cn } from "@/lib/utils";

/**
 * A text diff: removed lines on a red tint with a minus, added lines on a green tint with a plus, unchanged lines plain. The marks are real characters
 * (and screen reader text), so colour is never the only signal. Long unchanged runs collapse to a line saying how many were left out.
 */
export function DiffView({ lines, label, className }: { lines: DiffLine[]; label: string; className?: string }) {
  const shown: (DiffLine | { op: "skip"; n: number })[] = [];
  let run: DiffLine[] = [];
  const flush = () => {
    if (run.length > 6) { shown.push(...run.slice(0, 2), { op: "skip", n: run.length - 4 }, ...run.slice(-2)); } else shown.push(...run);
    run = [];
  };
  for (const l of lines) { if (l.op === "same") run.push(l); else { flush(); shown.push(l); } }
  flush();
  return (
    <div role="group" aria-label={label} className={cn("overflow-hidden rounded-md border bg-background text-sm", className)}>
      {shown.map((l, i) =>
        l.op === "skip" ? (
          <p key={i} className="border-y bg-muted/40 px-3 py-1 text-xs text-muted-foreground">{l.n} unchanged lines</p>
        ) : (
          <div key={i} className={cn("flex gap-2 px-3 py-1 leading-relaxed", l.op === "add" && "bg-success-bg/70 text-success-fg", l.op === "del" && "bg-danger-bg/70 text-danger-fg")}>
            <span aria-hidden className="mt-1 w-3 shrink-0">{l.op === "add" ? <PlusIcon className="size-3" /> : l.op === "del" ? <MinusIcon className="size-3" /> : null}</span>
            <span className="sr-only">{l.op === "add" ? "Added: " : l.op === "del" ? "Removed: " : "Unchanged: "}</span>
            <span className={cn("min-w-0 flex-1 whitespace-pre-wrap break-words", l.op === "del" && "line-through decoration-danger-fg/40")}>{l.text || " "}</span>
          </div>
        ),
      )}
    </div>
  );
}
