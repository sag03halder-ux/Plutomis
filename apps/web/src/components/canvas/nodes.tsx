"use client";

/**
 * The node and connector types of the canvas. Every look here is built from Plutomis's tokens and shadcn
 * conventions: the record card is the same card as a Posts row (rounded-xl border bg-card, status pill, quiet meta).
 */

import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  NodeResizer,
  Position,
  useInternalNode,
  type EdgeProps,
  type NodeProps,
} from "@xyflow/react";
import { AlertCircle, ArrowUpRight, FileText, Frame as FrameIcon, Image as ImageIcon, ListChecks, Mail, PenLine, Plus, Shapes, UserPlus } from "lucide-react";
import { cn } from "@/lib/utils";
import { serializeRefText, splitRefs, type FlowEdge, type FlowNode } from "@/lib/canvas/model";
import { pickSides, sidePoint, type Side } from "@/lib/canvas/route";
import { useCanvasEditorApi } from "./canvas-context";
import { StatusPill } from "./StatusPill";
import { recordToneOf, swatchOf } from "./palette";

const SIDES: [string, Position][] = [
  ["t", Position.Top],
  ["r", Position.Right],
  ["b", Position.Bottom],
  ["l", Position.Left],
];

/** One handle per side. Any handle can start or end a connector (loose mode), so a connector can leave from any side. */
function NodeHandles({ disabled }: { disabled: boolean }) {
  if (disabled) return null;
  return (
    <>
      {SIDES.map(([id, position]) => (
        <Handle key={id} id={id} type="source" position={position} />
      ))}
    </>
  );
}

function Resizer({ selected, minWidth = 96, minHeight = 48 }: { selected: boolean; minWidth?: number; minHeight?: number }) {
  const { readOnly, beginGesture } = useCanvasEditorApi();
  return <NodeResizer isVisible={selected && !readOnly} minWidth={minWidth} minHeight={minHeight} onResizeStart={beginGesture} />;
}

// ---------------------------------------------------------------------------
// Text with references
// ---------------------------------------------------------------------------

const TYPE_ICON: Record<string, typeof Mail> = {
  campaign: Mail,
  lead: UserPlus,
  lead_sheet: ListChecks,
  post: PenLine,
  canvas: Shapes,
};
const TYPE_LABEL: Record<string, string> = {
  campaign: "Campaign",
  lead: "Lead",
  lead_sheet: "Lead sheet",
  post: "Post",
  canvas: "Canvas",
  user: "Member",
};

function RefChip({ type, id, label }: { type: string; id: string; label: string }) {
  const { cards, open } = useCanvasEditorApi();
  const card = cards[`${type}/${id}`];
  const unavailable = card ? !card.available : false;
  const Icon = TYPE_ICON[type] ?? FileText;
  return (
    <button
      type="button"
      disabled={unavailable || !card?.href}
      onClick={(e) => {
        e.stopPropagation();
        if (card?.href) open(card.href);
      }}
      className={cn(
        "nodrag mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 align-baseline text-[0.85em] font-medium",
        unavailable ? "bg-muted text-muted-foreground" : "bg-primary/10 text-blue-800 hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-primary/[0.12] dark:text-blue-200",
      )}
    >
      <Icon className="size-3 shrink-0" />
      <span className="truncate">{unavailable ? "Unavailable" : card?.label ?? label}</span>
    </button>
  );
}

/** Shows text with its references as chips, and edits it in place (double click). Typing @ links a record. */
function EditableText({
  nodeId,
  value,
  placeholder,
  className,
  style,
  onCommit,
  centered,
}: {
  nodeId: string;
  value: string | null;
  placeholder: string;
  className?: string;
  style?: CSSProperties;
  onCommit: (text: string | null) => void;
  centered?: boolean;
}) {
  const { readOnly, autoEditId, clearAutoEdit, pickRecord } = useCanvasEditorApi();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  const picking = useRef(false);
  const cancelled = useRef(false);

  const start = useCallback(() => {
    if (readOnly) return;
    cancelled.current = false;
    setDraft(value ?? "");
    setEditing(true);
  }, [readOnly, value]);

  useEffect(() => {
    if (autoEditId === nodeId) {
      clearAutoEdit();
      start();
    }
  }, [autoEditId, nodeId, clearAutoEdit, start]);

  useEffect(() => {
    if (editing) {
      const el = ref.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editing]);

  const finish = () => {
    setEditing(false);
    if (cancelled.current) return;
    const next = draft.trim() === "" ? null : draft;
    if (next !== (value ?? null)) onCommit(next);
  };

  if (editing) {
    return (
      <textarea
        ref={ref}
        value={draft}
        aria-label="Edit text"
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (!picking.current) finish();
        }}
        onKeyDown={async (e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            cancelled.current = true;
            ref.current?.blur();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            ref.current?.blur();
          } else if (e.key === "@" && !e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            const at = ref.current?.selectionStart ?? draft.length;
            picking.current = true;
            const rec = await pickRecord("link");
            picking.current = false;
            if (rec) {
              const insert = serializeRefText(rec.label, rec.type, rec.id);
              setDraft((d) => d.slice(0, at) + insert + d.slice(at));
            }
            requestAnimationFrame(() => ref.current?.focus());
          }
        }}
        className={cn("nodrag nowheel nopan h-full w-full resize-none bg-transparent text-sm outline-none placeholder:text-foreground/65", centered && "text-center", className)}
        style={style}
      />
    );
  }

  const parts = value ? splitRefs(value) : [];
  return (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        start();
      }}
      className={cn("h-full w-full overflow-hidden whitespace-pre-wrap break-words text-sm leading-snug", centered && "flex items-center justify-center text-center", className)}
      style={style}
    >
      {parts.length === 0 ? (
        <span className="text-foreground/65">{readOnly ? "" : placeholder}</span>
      ) : (
        <span>
          {parts.map((p, i) => (p.kind === "text" ? <span key={i}>{p.text}</span> : <RefChip key={i} type={p.type} id={p.id} label={p.label} />))}
        </span>
      )}
    </div>
  );
}

/** one clean 2px line in the brand blue; the resize squares and connection dots sit on it */
const selectedRing = "ring-2 ring-primary";
/** a resting card on the board: two soft layers, so it sits on the dots instead of being drawn on them */
const lift = "shadow-[0_1px_1px_hsl(0_0%_0%/0.05),0_10px_24px_-12px_hsl(0_0%_0%/0.28)]";

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export const NoteNode = memo(function NoteNode({ id, data, selected }: NodeProps<FlowNode>) {
  const { readOnly, updateNode } = useCanvasEditorApi();
  const sw = swatchOf(data.style?.color, "yellow");
  return (
    <>
      <Resizer selected={!!selected} minWidth={112} minHeight={72} />
      <div className={cn("relative h-full w-full overflow-hidden rounded-xl border text-foreground transition-shadow motion-reduce:transition-none has-[textarea]:ring-4 has-[textarea]:ring-primary/30", sw.note, lift, selected && selectedRing)}>
        <div className="h-full p-4">
          <EditableText
            nodeId={id}
            value={data.text_md}
            placeholder="Write a note"
            className="text-[15px] leading-relaxed [mask-image:linear-gradient(to_bottom,#000_calc(100%-18px),transparent)]"
            onCommit={(text_md) => updateNode(id, { text_md })}
            style={data.style?.fontSize ? { fontSize: data.style.fontSize } : undefined}
          />
        </div>
      </div>
      <NodeHandles disabled={readOnly} />
    </>
  );
});

export const TextNode = memo(function TextNode({ id, data, selected }: NodeProps<FlowNode>) {
  const { readOnly, updateNode } = useCanvasEditorApi();
  return (
    <>
      <Resizer selected={!!selected} minWidth={64} minHeight={28} />
      <div className={cn("h-full w-full rounded-lg px-1.5", selected && selectedRing)}>
        <EditableText
          nodeId={id}
          value={data.text_md}
          placeholder="Text"
          className="font-semibold leading-tight tracking-tight text-foreground"
          style={{ fontSize: data.style?.fontSize ?? 22 }}
          onCommit={(text_md) => updateNode(id, { text_md })}
        />
      </div>
      <NodeHandles disabled={readOnly} />
    </>
  );
});

export const ShapeNode = memo(function ShapeNode({ id, data, selected }: NodeProps<FlowNode>) {
  const { readOnly, updateNode } = useCanvasEditorApi();
  const sw = swatchOf(data.style?.color, "gray");
  const shape = data.style?.shape ?? "rectangle";
  // one svg layer: the fill and the line are the same path, so there is no second copy to drift when the shape is resized
  const cls = cn("stroke-[2]", selected ? "fill-primary/10 stroke-primary" : cn(sw.shapeFill, sw.shapeStroke));
  return (
    <>
      <Resizer selected={!!selected} minWidth={64} minHeight={48} />
      <div className="relative h-full w-full drop-shadow-[0_8px_14px_hsl(0_0%_0%/0.12)]">
        <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {shape === "ellipse" ? (
            <ellipse cx="50" cy="50" rx="49" ry="49" className={cls} vectorEffect="non-scaling-stroke" />
          ) : shape === "diamond" ? (
            <polygon points="50,1 99,50 50,99 1,50" className={cls} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          ) : (
            <rect x="1" y="1" width="98" height="98" rx="8" className={cls} vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        <div className={cn("relative h-full", shape === "rectangle" ? "p-3.5" : "px-[18%] py-[14%]")}>
          <EditableText nodeId={id} value={data.text_md} placeholder="Label" centered className="text-[15px] font-medium text-foreground" onCommit={(text_md) => updateNode(id, { text_md })} />
        </div>
      </div>
      <NodeHandles disabled={readOnly} />
    </>
  );
});

export const FrameNode = memo(function FrameNode({ id, data, selected }: NodeProps<FlowNode>) {
  const { readOnly, updateNode } = useCanvasEditorApi();
  const titled = !!data.text_md || !readOnly;
  return (
    <>
      <Resizer selected={!!selected} minWidth={160} minHeight={120} />
      <div className={cn("relative h-full w-full rounded-2xl border bg-muted/30 transition-colors", selected ? "border-primary/70 bg-primary/[0.04]" : "border-border")}>
        {titled && (
          <div className="absolute -top-4 left-4 z-10 flex h-8 max-w-[calc(100%-2rem)] items-center gap-2 rounded-lg border bg-card px-2.5 shadow-sm">
            <FrameIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="h-5 min-w-[5.5rem] max-w-[18rem]">
              <EditableText
                nodeId={id}
                value={data.text_md}
                placeholder={readOnly ? "" : "Frame title"}
                className="text-[13px] font-semibold leading-5 text-foreground"
                onCommit={(text_md) => updateNode(id, { text_md })}
              />
            </div>
          </div>
        )}
      </div>
      <NodeHandles disabled={readOnly} />
    </>
  );
});

export const RecordNode = memo(function RecordNode({ data, selected, height }: NodeProps<FlowNode>) {
  const { cards, open, readOnly } = useCanvasEditorApi();
  const type = data.record_type ?? "";
  const card = cards[`${type}/${data.record_id}`];
  const loading = !card;
  const unavailable = !!card && !card.available;
  const Icon = unavailable ? AlertCircle : TYPE_ICON[type] ?? FileText;
  const tone = unavailable ? { tile: "bg-muted ring-border", icon: "text-muted-foreground" } : recordToneOf(type);
  const href = card?.available ? card.href : null;
  return (
    <>
      <Resizer selected={!!selected} minWidth={220} minHeight={92} />
      <div
        className={cn(
          "group/card relative flex h-full w-full flex-col justify-between overflow-hidden rounded-xl border bg-card p-3.5 transition-[box-shadow,border-color]",
          lift,
          !unavailable && "hover:border-foreground/30",
          selected && selectedRing,
          unavailable && "border-dashed bg-muted/40 shadow-none",
        )}
      >
        <div className="flex items-start gap-3">
          <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset", tone.tile)}>
            <Icon className={cn("size-[18px]", tone.icon)} aria-hidden />
          </div>
          <div className="min-w-0 flex-1 pr-6">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{TYPE_LABEL[type] ?? type}</p>
            <p className={cn("text-[15px] font-semibold leading-snug", (height ?? 0) >= 124 ? "line-clamp-2" : "truncate", (unavailable || loading) && "text-muted-foreground")} title={card?.available ? card.label : undefined}>
              {loading ? "Loading..." : unavailable ? "Unavailable" : card.label}
            </p>
          </div>
        </div>
        {href && !readOnly && (
          <button
            type="button"
            aria-label={`Open ${card!.label}`}
            title="Open"
            onClick={(e) => {
              e.stopPropagation();
              open(href);
            }}
            className="nodrag absolute right-2 top-2 flex size-7 items-center justify-center rounded-lg border bg-card text-muted-foreground opacity-0 shadow-sm transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/card:opacity-100 motion-reduce:transition-none"
          >
            <ArrowUpRight className="size-4" aria-hidden />
          </button>
        )}
        <div className="mt-2 flex min-w-0 items-center gap-2">
          {card?.available && card.status && <StatusPill status={card.status} tone={card.status_tone} className="shrink-0" />}
          <p className="min-w-0 truncate text-xs text-muted-foreground">{unavailable ? "Deleted, or you cannot see it" : card?.summary ?? ""}</p>
        </div>
      </div>
      <NodeHandles disabled={readOnly} />
    </>
  );
});

/** Reserved by the schema: shown as a plain placeholder, the address is never fetched. */
export const ImageNode = memo(function ImageNode({ selected }: NodeProps<FlowNode>) {
  return (
    <>
      <Resizer selected={!!selected} />
      <div className={cn("flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed bg-muted/40 text-muted-foreground", selected && selectedRing)}>
        <ImageIcon className="size-5" />
        <span className="text-xs">Image</span>
      </div>
    </>
  );
});

export const NODE_TYPES = {
  note: NoteNode,
  text: TextNode,
  shape: ShapeNode,
  frame: FrameNode,
  record: RecordNode,
  image_url_placeholder: ImageNode,
};

// ---------------------------------------------------------------------------
// Connector with a label
// ---------------------------------------------------------------------------

const SIDE_POSITION: Record<Side, Position> = { t: Position.Top, r: Position.Right, b: Position.Bottom, l: Position.Left };

/**
 * A connector that was saved without sides (the agent's "connect", an import) used to leave from the top of both cards, so it ran along their
 * edges. With no handle stored it now picks the two facing sides from where the cards are (lib/canvas/route.ts), and keeps following them as they move.
 */
function useAutoRoute(props: EdgeProps<FlowEdge>) {
  const { source, target, sourceHandleId, targetHandleId } = props;
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  if (sourceHandleId || targetHandleId || !from || !to) return null;
  const rect = (n: typeof from) => ({
    x: n.internals.positionAbsolute.x,
    y: n.internals.positionAbsolute.y,
    w: n.measured.width ?? n.width ?? 0,
    h: n.measured.height ?? n.height ?? 0,
  });
  const a = rect(from);
  const b = rect(to);
  const sides = pickSides(a, b);
  if (!sides) return null;
  const p1 = sidePoint(a, sides.out);
  const p2 = sidePoint(b, sides.in);
  return { sourceX: p1.x, sourceY: p1.y, targetX: p2.x, targetY: p2.y, sourcePosition: SIDE_POSITION[sides.out], targetPosition: SIDE_POSITION[sides.in] };
}

export const LabeledEdge = memo(function LabeledEdge(props: EdgeProps<FlowEdge>) {
  const { id, data, selected, markerEnd } = props;
  const { readOnly, updateEdge } = useCanvasEditorApi();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data?.label ?? "");
  const route = useAutoRoute(props) ?? props;
  const [path, labelX, labelY] = getBezierPath({
    sourceX: route.sourceX,
    sourceY: route.sourceY,
    targetX: route.targetX,
    targetY: route.targetY,
    sourcePosition: route.sourcePosition,
    targetPosition: route.targetPosition,
    curvature: 0.32,
  });
  const dashed = data?.style?.dashed;
  const color = data?.style?.color ? swatchOf(data.style.color) : null;

  const commit = () => {
    setEditing(false);
    const next = draft.trim() === "" ? null : draft.trim();
    if (next !== (data?.label ?? null)) updateEdge(id, { label: next });
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={data?.style?.arrow === false ? undefined : markerEnd}
        className={cn(color && !selected && color.edge)}
        style={dashed ? { strokeDasharray: "7 5" } : undefined}
        interactionWidth={24}
      />
      <EdgeLabelRenderer>
        <div
          className="nodrag nopan absolute"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: "all" }}
          onDoubleClick={() => {
            if (readOnly) return;
            setDraft(data?.label ?? "");
            setEditing(true);
          }}
        >
          {editing ? (
            <input
              autoFocus
              value={draft}
              maxLength={200}
              aria-label="Connector label"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") commit();
                if (e.key === "Escape") setEditing(false);
              }}
              className="h-8 w-44 rounded-full border bg-card px-3.5 text-xs shadow-sm outline-none ring-2 ring-primary/40"
            />
          ) : data?.label ? (
            <span className={cn("inline-flex max-w-52 items-center truncate rounded-full border bg-card px-2.5 py-0.5 text-xs font-medium text-foreground/80 shadow-sm", selected && "border-primary/60 text-foreground")}>{data.label}</span>
          ) : selected && !readOnly ? (
            <button
              type="button"
              onClick={() => {
                setDraft("");
                setEditing(true);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-dashed bg-card px-2.5 py-0.5 text-xs font-medium text-muted-foreground shadow-sm hover:border-primary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Plus className="size-3" /> Label
            </button>
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </>
  );
});

export const EDGE_TYPES = { labeled: LabeledEdge };
