"use client";

/**
 * The canvas editor: React Flow with Plutomis's tokens, a floating toolbar, a selection panel, the agent's pending
 * proposals, and the autosave indicator. Lazy-loaded with the route, so React Flow is not in the main bundle.
 */

import "@xyflow/react/dist/base.css";
import "./canvas.css";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { Background, BackgroundVariant, ConnectionMode, MarkerType, MiniMap, NodeToolbar, Panel, Position, ReactFlow, ReactFlowProvider, SelectionMode, useReactFlow, useStore, type FinalConnectionState } from "@xyflow/react";
import { toast } from "sonner";
import {
  ArrowLeft,
  Bot,
  Check,
  Circle,
  Copy,
  Diamond,
  Frame as FrameIcon,
  Grid3x3,
  Hand,
  Link2,
  Loader2,
  Map as MapIcon,
  Maximize,
  Minus,
  MousePointer2,
  MoreHorizontal,
  Pencil,
  Redo2,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  ChevronDown,
  Archive,
  ArchiveRestore,
  Lock,
  Users,
  Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollFrame } from "@/components/ds/ScrollFrame";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isMac, useShortcuts } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import type { CanvasCard, CanvasColor, CanvasDetail, CanvasProposal, NodeKind, ProposalOp, ShapeKind } from "@/lib/api/canvas-api";
import { acceptProposal, rejectProposal } from "@/lib/api/canvas-api";
import { GRID, COLORS, snap } from "@/lib/canvas/model";
import { CanvasEditorContext, type CanvasEditorApi, type PickMode, type PickedRecord } from "./canvas-context";
import { EDGE_TYPES, NODE_TYPES } from "./nodes";
import { SWATCHES } from "./palette";
import { useCanvasEditor, type SaveStatus } from "./useCanvasEditor";
import RecordPicker from "./RecordPicker";

/** true below Tailwind's `sm` (640px): a phone, where a floating toolbar over a node can run off the screen */
function useNarrow(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const mq = window.matchMedia("(max-width: 639px)");
      mq.addEventListener("change", notify);
      return () => mq.removeEventListener("change", notify);
    },
    () => window.matchMedia("(max-width: 639px)").matches,
    () => false,
  );
}

type Tool = "select" | "hand" | "note" | "text" | "shape" | "frame";

export interface CanvasEditorProps {
  detail: CanvasDetail;
  serverCards: Record<string, CanvasCard>;
  proposals: CanvasProposal[];
  /** discard local state and load the board again */
  onReload: () => void;
  onRename: (title: string) => Promise<void>;
  onDuplicate: () => void;
  onArchive: (archived: boolean) => void;
  onDelete: () => void;
  onVisibility: (v: "workspace" | "private") => void;
}

export default function CanvasEditor(props: CanvasEditorProps) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}

// ---------------------------------------------------------------------------

function ToolButton({ icon: Icon, label, shortcut, active, onClick, disabled, soft }: { icon: typeof Hand; label: string; shortcut?: string; active?: boolean; onClick: () => void; disabled?: boolean; soft?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={active}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            "relative inline-flex shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none",
            soft ? "size-8 max-sm:size-10" : "size-10 max-sm:size-11",
            active && "bg-primary/15 text-primary ring-1 ring-inset ring-primary/30 hover:bg-primary/20 hover:text-primary",
          )}
        >
          <Icon className={soft ? "size-4" : "size-5"} aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="flex items-center gap-2">
        {label}
        {shortcut && <Kbd className="border-primary-foreground/30 bg-transparent text-primary-foreground">{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

/** Zoom and the minimap switch: one quiet pill in the corner instead of a stack of square buttons. */
function ZoomPill({ showMap, onToggleMap, canShowMap }: { showMap: boolean; onToggleMap: () => void; canShowMap: boolean }) {
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow();
  const zoom = useStore((st) => st.transform[2]);
  return (
    <Panel position="bottom-left" className="!m-4 max-sm:!mb-[4.75rem] max-sm:!ml-2">
      <div className="flex items-center gap-0.5 rounded-xl border bg-card/95 p-1 shadow-lg backdrop-blur" role="group" aria-label="Zoom">
        <ToolButton icon={Minus} label="Zoom out" soft onClick={() => void zoomOut({ duration: 160 })} />
        <button
          type="button"
          onClick={() => void zoomTo(1, { duration: 200 })}
          aria-label="Reset zoom to 100%"
          title="Reset zoom to 100%"
          className="h-8 min-w-12 rounded-lg px-1.5 text-xs font-medium tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-10 motion-reduce:transition-none"
        >
          {Math.round(zoom * 100)}%
        </button>
        <ToolButton icon={Plus} label="Zoom in" soft onClick={() => void zoomIn({ duration: 160 })} />
        <Separator orientation="vertical" className="mx-1 h-5" />
        <ToolButton icon={Maximize} label="Fit the board to the screen" soft onClick={() => void fitView({ padding: 0.25, maxZoom: 1, duration: 250 })} />
        {canShowMap && <ToolButton icon={MapIcon} label={showMap ? "Hide the minimap" : "Show the minimap"} soft active={showMap} onClick={onToggleMap} />}
      </div>
    </Panel>
  );
}

function SaveIndicator({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  // on a phone only the mark shows (the words stay for screen readers), so the title keeps its room
  const text = "max-sm:sr-only";
  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground" role="status" aria-live="polite">
      {status === "saved" && (
        <>
          <Check className="size-3.5" aria-hidden /> <span className={text}>Saved</span>
        </>
      )}
      {status === "saving" && (
        <>
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> <span className={text}>Saving...</span>
        </>
      )}
      {status === "dirty" && (
        <>
          <span className="size-2 rounded-full bg-amber-500" aria-hidden /> <span className={text}>Unsaved changes</span>
        </>
      )}
      {status === "error" && (
        <>
          <span className="size-2 rounded-full bg-red-500" aria-hidden /> Not saved
          <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onRetry}>
            Retry
          </Button>
        </>
      )}
      {status === "conflict" && (
        <>
          <span className="size-2 rounded-full bg-red-500" aria-hidden /> Out of date
        </>
      )}
    </div>
  );
}

function describeOp(op: ProposalOp): string {
  switch (op.op) {
    case "add_node":
      return op.kind === "record" ? `Add a ${String(op.record_type).replace(/_/g, " ")} card` : `Add ${op.kind === "frame" ? "a frame" : `a ${op.kind}`}${op.text_md ? `: ${op.text_md.slice(0, 60)}` : ""}`;
    case "move_node":
      return "Move an item";
    case "update_node":
      return "Edit an item";
    case "connect":
      return `Connect two items${op.label ? ` (${op.label})` : ""}`;
    default:
      return "Change";
  }
}

/** The agent's suggestions sit in a strip under the header, not over the board, so they never hide the thing they are about. */
function ProposalBar({ proposals, canvasId, flush, onReload }: { proposals: CanvasProposal[]; canvasId: string; flush: () => Promise<void>; onReload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (proposals.length === 0) return null;
  const run = async (p: CanvasProposal, accept: boolean) => {
    setBusy(p.id);
    try {
      if (accept) {
        await flush();
        await acceptProposal(canvasId, p.id);
        toast.success("Changes applied");
      } else {
        await rejectProposal(canvasId, p.id);
      }
      onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the proposal");
      onReload();
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="shrink-0 divide-y divide-primary/10 border-b border-primary/20 bg-primary/[0.05]" role="region" aria-label="Suggestions from Pluto">
      {proposals.slice(0, 3).map((p, i) => (
        <div key={p.id} className={cn("flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4", i === 0 ? "flex" : "hidden sm:flex")}>
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <Bot className="size-4" aria-hidden />
          </div>
          <div className="min-w-0 flex-1 basis-56">
            <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
              Pluto suggests {p.operations.length} change{p.operations.length === 1 ? "" : "s"}
              {p.stale && <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300">Out of date</span>}
            </p>
            <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
              {p.reason && <p className="line-clamp-2">{p.reason}</p>}
              <Popover>
                <PopoverTrigger asChild>
                  <button type="button" className="inline-flex items-center gap-1 rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    See what changes <ChevronDown className="size-3" aria-hidden />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-72 p-3">
                  <ul className="space-y-1.5 text-xs">
                    {p.operations.slice(0, 50).map((op, i) => (
                      <li key={i} className="flex items-start gap-2 text-muted-foreground">
                        <span className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" aria-hidden />
                        {describeOp(op)}
                      </li>
                    ))}
                  </ul>
                </PopoverContent>
              </Popover>
            </div>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Button variant="outline" size="sm" disabled={busy === p.id} onClick={() => run(p, false)}>
              Dismiss
            </Button>
            <Button size="sm" disabled={busy === p.id || p.stale} onClick={() => run(p, true)} title={p.stale ? "The canvas changed after this was suggested" : undefined}>
              {busy === p.id ? <Loader2 className="animate-spin" /> : <Check />} Apply
            </Button>
          </div>
        </div>
      ))}
      {proposals.length > 3 && <p className="hidden px-4 py-1.5 text-xs text-muted-foreground sm:block">{proposals.length - 3} more suggestion{proposals.length - 3 === 1 ? "" : "s"} will show after you handle these.</p>}
      {proposals.length > 1 && <p className="px-3 py-1.5 text-xs text-muted-foreground sm:hidden">{proposals.length - 1} more suggestion{proposals.length === 2 ? "" : "s"} will show after you handle this one.</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Editor({ detail, serverCards, proposals, onReload, onRename, onDuplicate, onArchive, onDelete, onVisibility }: CanvasEditorProps) {
  const navigate = useNavigate();
  const { screenToFlowPosition } = useReactFlow();
  const archived = !!detail.canvas.archived_at;
  const readOnly = archived;
  const ed = useCanvasEditor({ canvasId: detail.canvas.id, initial: detail, serverCards, readOnly });
  const wrapper = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();

  const [tool, setTool] = useState<Tool>("select");
  const [shapeTool, setShapeTool] = useState<ShapeKind>("rectangle");
  const [snapOn, setSnapOn] = useState(true);
  const [showMap, setShowMap] = useState(() => {
    try {
      return localStorage.getItem("gp-canvas-minimap") !== "off";
    } catch {
      return true;
    }
  });
  const toggleMap = () =>
    setShowMap((v) => {
      try {
        localStorage.setItem("gp-canvas-minimap", v ? "off" : "on");
      } catch {
        /* a private window: the choice just is not remembered */
      }
      return !v;
    });
  const [connecting, setConnecting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(detail.canvas.title);
  const [pick, setPick] = useState<{ mode: PickMode; resolve: (r: PickedRecord | null) => void } | null>(null);
  const recordsAdded = useRef(0);

  const pickRecord = useCallback((mode: PickMode) => new Promise<PickedRecord | null>((resolve) => setPick({ mode, resolve })), []);
  const finishPick = (rec: PickedRecord | null) => {
    pick?.resolve(rec);
    setPick(null);
  };

  const centerOfView = useCallback(() => {
    const r = wrapper.current?.getBoundingClientRect();
    const p = screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 800) / 2, y: (r?.top ?? 0) + (r?.height ?? 600) / 2 });
    const n = recordsAdded.current++ % 6;
    return { x: snap(p.x + n * 24, snapOn), y: snap(p.y + n * 24, snapOn) };
  }, [screenToFlowPosition, snapOn]);

  const addRecordFromPicker = useCallback(async () => {
    if (readOnly) return;
    const rec = await pickRecord("card");
    if (rec) ed.addRecord(rec, centerOfView());
    setTool("select");
  }, [readOnly, pickRecord, ed, centerOfView]);

  const placeAt = useCallback(
    (kind: NodeKind, point: { x: number; y: number }, shape?: ShapeKind) => {
      const at = { x: snap(point.x, snapOn), y: snap(point.y, snapOn) };
      ed.addNode(kind, at, kind === "shape" ? { style: { shape: shape ?? "rectangle", color: "gray" } } : {});
    },
    [ed, snapOn],
  );

  const onPaneClick = useCallback(
    (e: React.MouseEvent) => {
      if (readOnly || tool === "select" || tool === "hand") return;
      const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      placeAt(tool === "shape" ? "shape" : tool, p, shapeTool);
      setTool("select");
    },
    [readOnly, tool, screenToFlowPosition, placeAt, shapeTool],
  );

  const onWrapperDoubleClick = (e: React.MouseEvent) => {
    if (readOnly || !(e.target as HTMLElement).classList.contains("react-flow__pane")) return;
    placeAt("note", screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const open = useCallback(
    (href: string) => {
      if (href.startsWith("/")) navigate(href);
    },
    [navigate],
  );

  const api = useMemo<CanvasEditorApi>(
    () => ({ readOnly, cards: ed.cards, updateNode: ed.updateNode, updateEdge: ed.updateEdge, beginGesture: ed.beginGesture, pickRecord, autoEditId: ed.autoEditId, clearAutoEdit: ed.clearAutoEdit, open }),
    [readOnly, ed.cards, ed.updateNode, ed.updateEdge, ed.beginGesture, pickRecord, ed.autoEditId, ed.clearAutoEdit, open],
  );

  // ---- shortcuts (never while typing, see lib/shortcuts.ts) ----------------------------------------------------
  useShortcuts([
    { keys: "v", handler: () => setTool("select") },
    { keys: "h", handler: () => setTool("hand") },
    { keys: "n", handler: () => !readOnly && setTool("note") },
    { keys: "t", handler: () => !readOnly && setTool("text") },
    { keys: "r", handler: () => !readOnly && (setShapeTool("rectangle"), setTool("shape")) },
    { keys: "f", handler: () => !readOnly && setTool("frame") },
    { keys: "escape", handler: () => setTool("select") },
    { keys: "delete", handler: () => ed.deleteSelection() },
    { keys: "backspace", handler: () => ed.deleteSelection() },
    { keys: "mod+z", handler: (e) => (e.shiftKey ? ed.redo() : ed.undo()) },
    { keys: "mod+y", handler: () => ed.redo() },
    { keys: "mod+c", handler: () => ed.copy() },
    { keys: "mod+v", handler: () => ed.paste() },
    { keys: "mod+d", handler: () => ed.duplicate() },
    { keys: "mod+a", handler: () => ed.selectAll() },
    { keys: "mod+s", allowInInput: true, handler: () => void ed.flush() },
  ]);

  // ---- derived UI state -----------------------------------------------------------------------------------------
  const selectedNodes = ed.nodes.filter((n) => n.selected);
  const selectedEdges = ed.edges.filter((e) => e.selected);
  const hasSelection = selectedNodes.length + selectedEdges.length > 0;
  const colorable = selectedNodes.some((n) => n.type === "note" || n.type === "shape") || selectedEdges.length > 0;
  const shapeSelected = selectedNodes.some((n) => n.type === "shape");
  const loose = selectedNodes.filter((n) => n.type !== "frame");
  const activeColor = (selectedNodes.find((n) => n.type === "note" || n.type === "shape")?.data.style?.color ?? selectedEdges[0]?.data?.style?.color) as CanvasColor | undefined;

  const ShapeIcon = shapeTool === "ellipse" ? Circle : shapeTool === "diamond" ? Diamond : Square;
  const cmd = isMac() ? "⌘" : "Ctrl";
  const placing = tool !== "select" && tool !== "hand";

  const commitTitle = async () => {
    setEditingTitle(false);
    const next = titleDraft.trim();
    if (!next || next === detail.canvas.title) return setTitleDraft(detail.canvas.title);
    try {
      await onRename(next);
    } catch {
      setTitleDraft(detail.canvas.title);
    }
  };

  useEffect(() => setTitleDraft(detail.canvas.title), [detail.canvas.title]);

  const onConnectEnd = useCallback((_e: unknown, state: FinalConnectionState) => {
    setConnecting(false);
    void state;
  }, []);
  const onNodeDragStart = useCallback(() => ed.beginGesture(), [ed]);

  // what the selection can do: the same buttons whether they float over the nodes or sit at the top for a connector
  const selectionLabel =
    selectedNodes.length + selectedEdges.length > 1
      ? `${selectedNodes.length + selectedEdges.length} selected`
      : selectedNodes[0]
        ? ({ note: "Note", text: "Text", shape: "Shape", frame: "Frame", record: "Card" } as Record<string, string>)[selectedNodes[0].type ?? ""] ?? "Item"
        : "Connector";
  const selectionBar = (
    <div className="nodrag nopan flex w-max max-w-[calc(100vw-1rem)] flex-wrap items-center justify-center gap-1 rounded-xl border bg-card/95 p-1 shadow-lg backdrop-blur" role="toolbar" aria-label="Selection">
      <span className="ml-1 mr-0.5 hidden rounded-md bg-muted px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-foreground/70 sm:inline">{selectionLabel}</span>
      {colorable && (
        <div className="flex items-center gap-1.5 px-2 max-sm:gap-1 max-sm:px-1" role="group" aria-label="Colour">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={SWATCHES[c].label}
              aria-pressed={activeColor === c}
              title={SWATCHES[c].label}
              onClick={() => ed.setColor(c)}
              className={cn(
                "size-[18px] shrink-0 rounded-full ring-offset-2 ring-offset-card transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-sm:size-6 motion-reduce:transition-none",
                SWATCHES[c].dot,
                activeColor === c && "ring-2 ring-primary",
              )}
            />
          ))}
        </div>
      )}
      {shapeSelected && (
        <>
          <Separator orientation="vertical" className="mx-1 h-5" />
          {(["rectangle", "ellipse", "diamond"] as ShapeKind[]).map((sh) => {
            const I = sh === "ellipse" ? Circle : sh === "diamond" ? Diamond : Square;
            return <ToolButton key={sh} soft icon={I} label={sh[0]!.toUpperCase() + sh.slice(1)} onClick={() => ed.setShape(sh)} />;
          })}
        </>
      )}
      {selectedEdges.length > 0 && (
        <>
          <Separator orientation="vertical" className="mx-1 h-5" />
          <Button variant="ghost" size="sm" className="h-8 shrink-0 max-sm:h-10" onClick={() => ed.setEdgeStyle({ dashed: !selectedEdges[0]!.data?.style?.dashed })}>
            {selectedEdges[0]!.data?.style?.dashed ? "Solid line" : "Dashed line"}
          </Button>
          <Button variant="ghost" size="sm" className="h-8 shrink-0 max-sm:h-10" onClick={() => ed.setEdgeStyle({ arrow: selectedEdges[0]!.data?.style?.arrow === false })}>
            {selectedEdges[0]!.data?.style?.arrow === false ? "Show arrow" : "Hide arrow"}
          </Button>
        </>
      )}
      <Separator orientation="vertical" className="mx-1 h-5" />
      {loose.length > 0 && <ToolButton soft icon={FrameIcon} label="Group in a frame" onClick={ed.frameSelection} />}
      {selectedNodes.length > 0 && <ToolButton soft icon={Copy} label="Duplicate" shortcut={`${cmd} D`} onClick={ed.duplicate} />}
      <ToolButton soft icon={Trash2} label="Delete" shortcut="Del" onClick={ed.deleteSelection} />
    </div>
  );

  const addNoteAtCentre = () => {
    const r = wrapper.current?.getBoundingClientRect();
    placeAt("note", screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 800) / 2, y: (r?.top ?? 0) + (r?.height ?? 600) / 2 }));
  };

  const shapeName = shapeTool[0]!.toUpperCase() + shapeTool.slice(1);

  return (
    <CanvasEditorContext.Provider value={api}>
      <TooltipProvider delayDuration={300}>
        <ScrollFrame className="flex-col bg-background">
          {/* Header */}
          <div className="flex h-14 shrink-0 items-center gap-1.5 border-b bg-card/70 px-2 backdrop-blur sm:gap-2 sm:px-4">
            <Button variant="ghost" size="icon" className="size-10 shrink-0 sm:size-9" aria-label="Back to canvases" onClick={() => navigate("/canvas")}>
              <ArrowLeft />
            </Button>
            <div className="min-w-0 flex-1 sm:flex-none">
              {editingTitle && !archived ? (
                <input
                  autoFocus
                  value={titleDraft}
                  maxLength={200}
                  aria-label="Canvas title"
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={commitTitle}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") {
                      setTitleDraft(detail.canvas.title);
                      setEditingTitle(false);
                    }
                  }}
                  className="h-9 w-full min-w-0 rounded-lg border bg-background px-2.5 text-[15px] font-semibold outline-none ring-2 ring-primary/30 sm:w-80"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => !archived && setEditingTitle(true)}
                  className="group flex max-w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[15px] font-semibold tracking-tight transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:hover:bg-transparent motion-reduce:transition-none sm:max-w-[28rem]"
                  title={archived ? undefined : "Rename"}
                  aria-label={archived ? undefined : `Rename canvas: ${detail.canvas.title}`}
                >
                  <span className="truncate">{detail.canvas.title}</span>
                  {!archived && <Pencil className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 max-sm:hidden" aria-hidden />}
                </button>
              )}
            </div>
            <span className="hidden items-center gap-1.5 rounded-full border bg-background px-2.5 py-1 text-xs font-medium text-muted-foreground md:inline-flex" title={detail.canvas.visibility === "private" ? "Only you can open this canvas" : "Everyone in the workspace can open this canvas"}>
              {detail.canvas.visibility === "private" ? <Lock className="size-3" aria-hidden /> : <Users className="size-3" aria-hidden />}
              {detail.canvas.visibility === "private" ? "Private" : "Workspace"}
            </span>
            <SaveIndicator status={ed.status} onRetry={() => void ed.flush()} />
            <div className="ml-auto flex items-center gap-1.5">
              <div className="flex items-center gap-0.5 rounded-xl border bg-background p-0.5" role="group" aria-label="History and grid">
                <ToolButton icon={Undo2} label="Undo" shortcut={`${cmd} Z`} soft onClick={ed.undo} disabled={!ed.canUndo || readOnly} />
                <ToolButton icon={Redo2} label="Redo" shortcut={`${cmd} ⇧ Z`} soft onClick={ed.redo} disabled={!ed.canRedo || readOnly} />
                <div className="hidden items-center sm:flex">
                  <Separator orientation="vertical" className="mx-0.5 h-4" />
                  <ToolButton icon={Grid3x3} label={snapOn ? "Snap to grid: on" : "Snap to grid: off"} active={snapOn} soft onClick={() => setSnapOn((v) => !v)} />
                </div>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-10 shrink-0 sm:size-9" aria-label="Canvas menu">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="sm:hidden" onClick={() => setSnapOn((v) => !v)}>
                    <Grid3x3 /> {snapOn ? "Snap to grid: on" : "Snap to grid: off"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onDuplicate}>
                    <Copy /> Duplicate
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onVisibility(detail.canvas.visibility === "private" ? "workspace" : "private")}>
                    {detail.canvas.visibility === "private" ? <Users /> : <Lock />}
                    {detail.canvas.visibility === "private" ? "Share with workspace" : "Make private"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onArchive(!archived)}>
                    {archived ? <ArchiveRestore /> : <Archive />} {archived ? "Restore" : "Archive"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setConfirmDelete(true)}>
                    <Trash2 /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {archived && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted/60 px-3 py-2 text-sm sm:px-4" role="status">
              <Archive className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 basis-48">This canvas is archived and read only.</span>
              <Button size="sm" variant="outline" onClick={() => onArchive(false)}>
                <ArchiveRestore /> Restore
              </Button>
            </div>
          )}
          <ProposalBar proposals={proposals} canvasId={detail.canvas.id} flush={ed.flush} onReload={onReload} />

          {/* Board */}
          <div ref={wrapper} className="relative min-h-0 flex-1" onDoubleClick={onWrapperDoubleClick}>
            <ReactFlow
              className={cn("gp-canvas", placing && "gp-tool-place", tool === "hand" && "gp-tool-hand", connecting && "connecting")}
              nodes={ed.nodes}
              edges={ed.edges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              onNodesChange={ed.onNodesChange}
              onEdgesChange={ed.onEdgesChange}
              onConnect={ed.onConnect}
              onConnectStart={() => setConnecting(true)}
              onConnectEnd={onConnectEnd}
              onNodeDragStart={onNodeDragStart}
              onNodeDragStop={ed.onNodeDragStop}
              onPaneClick={onPaneClick}
              defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 } }}
              connectionMode={ConnectionMode.Loose}
              snapToGrid={snapOn}
              snapGrid={[GRID, GRID]}
              fitView
              fitViewOptions={{ padding: 0.25, maxZoom: 1, minZoom: narrow ? 0.45 : undefined }}
              minZoom={0.1}
              maxZoom={2}
              selectionOnDrag={tool !== "hand"}
              panOnDrag={tool === "hand" ? true : [1, 2]}
              panActivationKeyCode="Space"
              selectionMode={SelectionMode.Partial}
              multiSelectionKeyCode={["Shift", "Meta", "Control"]}
              deleteKeyCode={null}
              zoomOnDoubleClick={false}
              nodesDraggable={!readOnly && tool !== "hand"}
              nodesConnectable={!readOnly}
              edgesFocusable={!readOnly}
              proOptions={{ hideAttribution: true }}
              aria-label="Canvas board"
            >
              <Background variant={BackgroundVariant.Dots} gap={GRID * 1.25} size={1.4} />
              <ZoomPill showMap={showMap} onToggleMap={toggleMap} canShowMap={ed.nodes.length > 0} />
              {ed.nodes.length > 0 && showMap && (
                <MiniMap className="!hidden md:!block" style={{ width: 176, height: 112 }} pannable zoomable position="bottom-right" nodeClassName={(n) => `gp-minimap-node gp-minimap-${n.type}`} aria-label="Minimap" />
              )}

              {hasSelection && !readOnly && (selectedNodes.length === 0 || narrow) && (
                <Panel position="top-center" className="!mt-3">
                  {selectionBar}
                </Panel>
              )}

              {/* over the selected nodes, so the controls are where the eyes are */}
              {hasSelection && !readOnly && selectedNodes.length > 0 && !narrow && (
                <NodeToolbar nodeId={selectedNodes.map((n) => n.id)} isVisible position={Position.Top} offset={16}>
                  {selectionBar}
                </NodeToolbar>
              )}

              {!readOnly && (
                <Panel position="bottom-center" className="!mb-4 max-w-[calc(100vw-1rem)] max-sm:!mb-3">
                  <div className="flex items-center gap-0.5 overflow-x-auto rounded-2xl border bg-card/95 p-1.5 shadow-xl backdrop-blur max-sm:p-1" role="toolbar" aria-label="Canvas tools">
                    <ToolButton icon={MousePointer2} label="Select" shortcut="V" active={tool === "select"} onClick={() => setTool("select")} />
                    <ToolButton icon={Hand} label="Pan" shortcut="H" active={tool === "hand"} onClick={() => setTool("hand")} />
                    <Separator orientation="vertical" className="mx-1 h-5 max-sm:mx-0.5" />
                    <ToolButton icon={StickyNote} label="Note" shortcut="N" active={tool === "note"} onClick={() => setTool("note")} />
                    <ToolButton icon={Type} label="Text" shortcut="T" active={tool === "text"} onClick={() => setTool("text")} />
                    <div className="flex items-center">
                      <ToolButton icon={ShapeIcon} label={shapeName} shortcut="R" active={tool === "shape"} onClick={() => setTool("shape")} />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button type="button" className="-ml-1 flex h-8 w-5 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11 max-sm:w-6" aria-label="Choose a shape">
                            <ChevronDown className="size-3" aria-hidden />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="center" side="top">
                          {(["rectangle", "ellipse", "diamond"] as ShapeKind[]).map((sh) => (
                            <DropdownMenuItem
                              key={sh}
                              onClick={() => {
                                setShapeTool(sh);
                                setTool("shape");
                              }}
                            >
                              {sh === "ellipse" ? <Circle /> : sh === "diamond" ? <Diamond /> : <Square />} {sh[0]!.toUpperCase() + sh.slice(1)}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <ToolButton icon={FrameIcon} label="Frame" shortcut="F" active={tool === "frame"} onClick={() => setTool("frame")} />
                    <Separator orientation="vertical" className="mx-1 h-5 max-sm:mx-0.5" />
                    <Button variant="secondary" size="sm" className="mx-0.5 h-10 shrink-0 gap-1.5 rounded-lg px-3 max-sm:size-11 max-sm:px-0" onClick={addRecordFromPicker}>
                      <Link2 aria-hidden /> <span className="max-sm:hidden">Add record</span>
                      <span className="sr-only sm:hidden">Add a record card</span>
                    </Button>
                  </div>
                </Panel>
              )}

              {ed.nodes.length === 0 && !readOnly && (
                <Panel position="top-center" className="!pointer-events-none !top-[18%]">
                  <div className="pointer-events-auto flex w-[min(26rem,calc(100vw-2rem))] flex-col items-center gap-4 rounded-2xl border bg-card/90 p-8 text-center shadow-xl backdrop-blur max-sm:p-6">
                    <div className="flex items-center gap-2" aria-hidden>
                      <span className="flex size-11 -rotate-6 items-center justify-center rounded-xl border border-amber-300/80 bg-amber-100 shadow-sm dark:border-amber-400/30 dark:bg-amber-400/15">
                        <StickyNote className="size-5 text-amber-700 dark:text-amber-300" />
                      </span>
                      <span className="flex size-11 items-center justify-center rounded-xl border bg-card shadow-sm">
                        <Link2 className="size-5 text-primary" />
                      </span>
                      <span className="flex size-11 rotate-6 items-center justify-center rounded-xl border border-violet-300/80 bg-violet-100 shadow-sm dark:border-violet-400/30 dark:bg-violet-400/15">
                        <Diamond className="size-5 text-violet-700 dark:text-violet-300" />
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-lg font-semibold tracking-tight">Start your board</p>
                      <p className="text-sm text-muted-foreground">Sketch a plan with notes, shapes and connectors, or drop in cards that stay linked to your campaigns, lead sheets, leads and posts.</p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Button onClick={addNoteAtCentre}>
                        <StickyNote /> Add a note
                      </Button>
                      <Button variant="outline" onClick={addRecordFromPicker}>
                        <Link2 /> Add a record
                      </Button>
                    </div>
                    <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground max-sm:hidden">
                      <span>
                        <Kbd>N</Kbd> note
                      </span>
                      <span>
                        <Kbd>T</Kbd> text
                      </span>
                      <span>Double click to add a note</span>
                    </p>
                  </div>
                </Panel>
              )}
            </ReactFlow>
          </div>
        </ScrollFrame>

        <RecordPicker open={!!pick} mode={pick?.mode ?? "card"} currentCanvasId={detail.canvas.id} onResult={finishPick} />

        <AlertDialog open={ed.status === "conflict"}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>This canvas was updated elsewhere</AlertDialogTitle>
              <AlertDialogDescription>Someone saved changes after you opened it. Reload to see the latest version. Edits you made since your last save will be lost.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogAction onClick={onReload}>Reload canvas</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this canvas?</AlertDialogTitle>
              <AlertDialogDescription>"{detail.canvas.title}" and its notes and connectors will be removed. The records its cards point to are not affected.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep canvas</AlertDialogCancel>
              <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={onDelete}>
                Delete canvas
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </TooltipProvider>
    </CanvasEditorContext.Provider>
  );
}
