import type { CSSProperties } from "react";
import { LayoutGrid } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CanvasListItem } from "@/lib/api/canvas-api";
import { swatchOf } from "./palette";

/** A small drawing of a board from the item rectangles the list endpoint returns, in the same colours the board uses. */
export function CanvasThumb({ preview, className, style }: { preview: CanvasListItem["preview"]; className?: string; style?: CSSProperties }) {
  if (preview.length === 0) {
    return (
      <div className={cn("flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground", className)} style={style}>
        <span className="flex size-9 items-center justify-center rounded-xl border bg-card shadow-sm">
          <LayoutGrid className="size-4" aria-hidden />
        </span>
        Empty board
      </div>
    );
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of preview) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  const pad = Math.max(maxX - minX, maxY - minY) * 0.05 + 8;
  const view = `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`;
  // frames first, so what sits inside them is drawn on top
  const ordered = [...preview].sort((a, b) => Number(b.kind === "frame") - Number(a.kind === "frame"));
  return (
    <svg viewBox={view} preserveAspectRatio="xMidYMid meet" className={cn("block", className)} style={style} aria-hidden>
      {ordered.map((n, i) => {
        if (n.kind === "frame") return <rect key={i} x={n.x} y={n.y} width={n.width} height={n.height} rx={18} className="fill-muted-foreground/[0.07] stroke-border" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />;
        if (n.kind === "record") {
          return (
            <g key={i}>
              <rect x={n.x} y={n.y} width={n.width} height={n.height} rx={12} className="fill-card stroke-border" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
              <rect x={n.x + n.height * 0.16} y={n.y + n.height * 0.16} width={n.height * 0.3} height={n.height * 0.3} rx={6} className="fill-primary/30" />
              <rect x={n.x + n.height * 0.58} y={n.y + n.height * 0.2} width={n.width * 0.5} height={n.height * 0.12} rx={3} className="fill-muted-foreground/50" />
              <rect x={n.x + n.height * 0.58} y={n.y + n.height * 0.42} width={n.width * 0.32} height={n.height * 0.1} rx={3} className="fill-muted-foreground/25" />
            </g>
          );
        }
        if (n.kind === "text") return <rect key={i} x={n.x} y={n.y + n.height / 2 - 5} width={n.width * 0.7} height={10} rx={5} className="fill-foreground/35" />;
        const sw = swatchOf((n.color ?? undefined) as any, n.kind === "note" ? "yellow" : "gray");
        return <rect key={i} x={n.x} y={n.y} width={n.width} height={n.height} rx={n.kind === "shape" ? 12 : 10} className={cn(sw.thumbFill, sw.thumbStroke)} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
  );
}
