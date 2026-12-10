import type { CanvasColor } from "@/lib/api/canvas-api";

/**
 * The seven board colours. A note or shape is a SOLID pastel in light mode and a deep tint of the same hue in dark mode, so text on it
 * always reads (foreground on pastel, foreground on a dark tint) and a board of mixed colours looks like one set, not like leftovers.
 * Every class is written out in full so Tailwind can see it.
 */
export interface Swatch {
  label: string;
  /** a note's surface: fill + edge, light and dark */
  note: string;
  /** a shape's svg fill and stroke */
  shapeFill: string;
  shapeStroke: string;
  /** a small solid accent (the dot in the picker, the stripe on a record icon) */
  dot: string;
  /** a connector line colour (currentColor on the path; important so it beats the base connector rule) */
  edge: string;
  /** the board thumbnail on the canvas list: svg fill and stroke */
  thumbFill: string;
  thumbStroke: string;
}

export const SWATCHES: Record<CanvasColor, Swatch> = {
  gray: {
    label: "Gray",
    note: "bg-slate-100 border-slate-300/80 dark:bg-slate-400/10 dark:border-slate-400/25",
    shapeFill: "fill-slate-100 dark:fill-slate-400/10", shapeStroke: "stroke-slate-400 dark:stroke-slate-400/60",
    dot: "bg-slate-400", edge: "!text-slate-500", thumbFill: "fill-slate-300/70 dark:fill-slate-400/20", thumbStroke: "stroke-slate-400/70 dark:stroke-slate-400/40",
  },
  yellow: {
    label: "Yellow",
    note: "bg-amber-100 border-amber-300/80 dark:bg-amber-400/15 dark:border-amber-400/30",
    shapeFill: "fill-amber-100 dark:fill-amber-400/15", shapeStroke: "stroke-amber-400 dark:stroke-amber-400/60",
    dot: "bg-amber-400", edge: "!text-amber-500", thumbFill: "fill-amber-300/70 dark:fill-amber-400/25", thumbStroke: "stroke-amber-500/60 dark:stroke-amber-400/50",
  },
  orange: {
    label: "Orange",
    note: "bg-orange-100 border-orange-300/80 dark:bg-orange-400/15 dark:border-orange-400/30",
    shapeFill: "fill-orange-100 dark:fill-orange-400/15", shapeStroke: "stroke-orange-400 dark:stroke-orange-400/60",
    dot: "bg-orange-500", edge: "!text-orange-500", thumbFill: "fill-orange-300/70 dark:fill-orange-400/25", thumbStroke: "stroke-orange-500/60 dark:stroke-orange-400/50",
  },
  pink: {
    label: "Pink",
    note: "bg-rose-100 border-rose-300/80 dark:bg-rose-400/15 dark:border-rose-400/30",
    shapeFill: "fill-rose-100 dark:fill-rose-400/15", shapeStroke: "stroke-rose-400 dark:stroke-rose-400/60",
    dot: "bg-rose-400", edge: "!text-rose-500", thumbFill: "fill-rose-300/70 dark:fill-rose-400/25", thumbStroke: "stroke-rose-500/60 dark:stroke-rose-400/50",
  },
  purple: {
    label: "Purple",
    note: "bg-violet-100 border-violet-300/80 dark:bg-violet-400/15 dark:border-violet-400/30",
    shapeFill: "fill-violet-100 dark:fill-violet-400/15", shapeStroke: "stroke-violet-400 dark:stroke-violet-400/60",
    dot: "bg-violet-500", edge: "!text-violet-500", thumbFill: "fill-violet-300/70 dark:fill-violet-400/25", thumbStroke: "stroke-violet-500/60 dark:stroke-violet-400/50",
  },
  blue: {
    label: "Blue",
    note: "bg-sky-100 border-sky-300/80 dark:bg-sky-400/15 dark:border-sky-400/30",
    shapeFill: "fill-sky-100 dark:fill-sky-400/15", shapeStroke: "stroke-sky-400 dark:stroke-sky-400/60",
    dot: "bg-sky-500", edge: "!text-sky-500", thumbFill: "fill-sky-300/70 dark:fill-sky-400/25", thumbStroke: "stroke-sky-500/60 dark:stroke-sky-400/50",
  },
  green: {
    label: "Green",
    note: "bg-emerald-100 border-emerald-300/80 dark:bg-emerald-400/15 dark:border-emerald-400/30",
    shapeFill: "fill-emerald-100 dark:fill-emerald-400/15", shapeStroke: "stroke-emerald-400 dark:stroke-emerald-400/60",
    dot: "bg-emerald-500", edge: "!text-emerald-500", thumbFill: "fill-emerald-300/70 dark:fill-emerald-400/25", thumbStroke: "stroke-emerald-500/60 dark:stroke-emerald-400/50",
  },
};

export const swatchOf = (color: CanvasColor | undefined, fallback: CanvasColor = "gray"): Swatch => SWATCHES[color ?? fallback] ?? SWATCHES[fallback];

/** The look of a record card by what it points at: an icon tile in the hue of its kind, so a board is scannable at a glance. */
export const RECORD_TONE: Record<string, { tile: string; icon: string }> = {
  campaign: { tile: "bg-sky-500/15 ring-sky-500/25", icon: "text-sky-600 dark:text-sky-300" },
  lead_sheet: { tile: "bg-violet-500/15 ring-violet-500/25", icon: "text-violet-600 dark:text-violet-300" },
  lead: { tile: "bg-emerald-500/15 ring-emerald-500/25", icon: "text-emerald-600 dark:text-emerald-300" },
  post: { tile: "bg-rose-500/15 ring-rose-500/25", icon: "text-rose-600 dark:text-rose-300" },
  canvas: { tile: "bg-slate-500/15 ring-slate-500/25", icon: "text-slate-600 dark:text-slate-300" },
};
export const recordToneOf = (type: string) => RECORD_TONE[type] ?? { tile: "bg-muted ring-border", icon: "text-muted-foreground" };
