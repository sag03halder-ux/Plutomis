"use client";

/**
 * Editor state for one canvas: the nodes and connectors on screen, local undo/redo, copy/paste, and autosave.
 *
 * Autosave is a diff, not an event log: "what the server holds" (fingerprints) against "what is on screen" gives ONE
 * batch for any number of changes (lib/canvas/model.ts buildBatch). Saves are serialised, quote the board version,
 * and a 409 stops autosave and asks for a reload instead of overwriting someone else's work.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addEdge, applyEdgeChanges, applyNodeChanges, type Connection, type EdgeChange, type NodeChange } from "@xyflow/react";
import { toast } from "sonner";
import { ApiError } from "@/lib/api/http";
import { saveCanvas, StaleCanvasError, type CanvasCard, type CanvasDetail, type NodeKind, type NodeStyle, type CanvasColor, type ShapeKind } from "@/lib/api/canvas-api";
import {
  History,
  absolutePosition,
  applySent,
  buildBatch,
  cleanSnapshot,
  copySelection,
  dtoToFlowEdge,
  dtoToFlowNode,
  fingerprintEdges,
  fingerprintNodes,
  makeNode,
  newId,
  pasteClipboard,
  removeNodes,
  reparent,
  sortForFlow,
  type CanvasNodeData,
  type Clipboard,
  type FlowEdge,
  type FlowNode,
  type Fingerprints,
} from "@/lib/canvas/model";
import type { PickedRecord } from "./canvas-context";

export type SaveStatus = "saved" | "dirty" | "saving" | "error" | "conflict";

const SAVE_DELAY_MS = 800;
const RETRY_MS = 5000;
const TEXT_NODES: NodeKind[] = ["note", "text", "shape", "frame"];

// Survives leaving and re-opening a board, so you can copy on one canvas and paste on another.
let clipboard: Clipboard | null = null;

export function useCanvasEditor({ canvasId, initial, serverCards, readOnly }: { canvasId: string; initial: CanvasDetail; serverCards: Record<string, CanvasCard>; readOnly: boolean }) {
  const [nodes, setNodesState] = useState<FlowNode[]>(() => sortForFlow(initial.nodes.map(dtoToFlowNode)));
  const [edges, setEdgesState] = useState<FlowEdge[]>(() => initial.edges.map(dtoToFlowEdge));
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const history = useRef(new History()).current;
  const [, setHistoryTick] = useState(0);
  const bumpHistory = () => setHistoryTick((n) => n + 1);

  const savedNodes = useRef<Fingerprints>(fingerprintNodes(nodes));
  const savedEdges = useRef<Fingerprints>(fingerprintEdges(edges));
  const version = useRef(initial.canvas.version);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const statusRef = useRef<SaveStatus>("saved");
  const setSaveStatus = (s: SaveStatus) => {
    statusRef.current = s;
    setStatus(s);
  };
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef<Promise<void> | null>(null);
  const failures = useRef(0);

  const [saveCards, setSaveCards] = useState<Record<string, CanvasCard>>({});
  const [hintCards, setHintCards] = useState<Record<string, CanvasCard>>({});
  const cards = useMemo(() => ({ ...hintCards, ...serverCards, ...saveCards }), [hintCards, serverCards, saveCards]);

  const [autoEditId, setAutoEditId] = useState<string | null>(null);
  const clearAutoEdit = useCallback(() => setAutoEditId(null), []);
  const pasteCount = useRef(0);

  const setDoc = useCallback((n: FlowNode[], e: FlowEdge[]) => {
    nodesRef.current = n;
    edgesRef.current = e;
    setNodesState(n);
    setEdgesState(e);
  }, []);

  // ---- autosave -----------------------------------------------------------------------------------------------

  const flush = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current);
    if (readOnly || statusRef.current === "conflict") return;
    if (inflight.current) {
      await inflight.current;
      return flush();
    }
    if (nodesRef.current.some((n) => n.dragging || n.resizing)) {
      timer.current = window.setTimeout(() => void flush(), 200);
      return;
    }
    const pending = buildBatch(version.current, savedNodes.current, savedEdges.current, nodesRef.current, edgesRef.current);
    if (!pending) {
      setSaveStatus("saved");
      return;
    }
    setSaveStatus("saving");
    const send = async (): Promise<boolean> => {
      try {
        const res = await saveCanvas(canvasId, pending.batch);
        version.current = res.version;
        savedNodes.current = applySent(savedNodes.current, pending.nodePrints, pending.batch.nodes.upsert.map((n) => n.id), pending.batch.nodes.delete);
        savedEdges.current = applySent(savedEdges.current, pending.edgePrints, pending.batch.edges.upsert.map((e) => e.id), pending.batch.edges.delete);
        failures.current = 0;
        setSaveCards((prev) => ({ ...prev, ...res.cards }));
        return true;
      } catch (err) {
        if (err instanceof StaleCanvasError) {
          setSaveStatus("conflict");
          return false;
        }
        failures.current += 1;
        setSaveStatus("error");
        const client = err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 408;
        if (failures.current === 1 || client) toast.error(err instanceof Error ? err.message : "Could not save the canvas");
        if (!client) timer.current = window.setTimeout(() => void flush(), Math.min(RETRY_MS * failures.current, 30_000));
        return false;
      }
    };
    const sending = send();
    inflight.current = sending.then(() => undefined);
    const ok = await sending;
    inflight.current = null;
    if (!ok) return;
    // Anything edited while that request was in flight goes in the next batch.
    if (buildBatch(version.current, savedNodes.current, savedEdges.current, nodesRef.current, edgesRef.current)) {
      setSaveStatus("dirty");
      timer.current = window.setTimeout(() => void flush(), 100);
    } else {
      setSaveStatus("saved");
    }
  }, [canvasId, readOnly]);

  const touch = useCallback(() => {
    if (readOnly || statusRef.current === "conflict") return;
    if (statusRef.current === "saved" || statusRef.current === "error") setSaveStatus("dirty");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [flush, readOnly]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (statusRef.current === "dirty" || statusRef.current === "saving" || statusRef.current === "error") {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const hidden = () => document.visibilityState === "hidden" && void flush();
    window.addEventListener("beforeunload", warn);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("visibilitychange", hidden);
      window.clearTimeout(timer.current);
      void flush(); // leaving the page: send what is left
    };
  }, [flush]);

  // ---- edits --------------------------------------------------------------------------------------------------

  /** One undoable change. */
  const commit = useCallback(
    (mutate: (n: FlowNode[], e: FlowEdge[]) => { nodes: FlowNode[]; edges: FlowEdge[] }) => {
      if (readOnly) return;
      history.push(cleanSnapshot(nodesRef.current, edgesRef.current));
      bumpHistory();
      const next = mutate(nodesRef.current, edgesRef.current);
      setDoc(next.nodes, next.edges);
      touch();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readOnly, setDoc, touch],
  );

  const beginGesture = useCallback(() => {
    if (readOnly) return;
    history.push(cleanSnapshot(nodesRef.current, edgesRef.current));
    bumpHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  const onNodesChange = useCallback(
    (changes: NodeChange<FlowNode>[]) => {
      const next = applyNodeChanges(changes, nodesRef.current);
      nodesRef.current = next;
      setNodesState(next);
      if (changes.some((c) => c.type === "position" || (c.type === "dimensions" && c.setAttributes))) touch();
    },
    [touch],
  );
  const onEdgesChange = useCallback((changes: EdgeChange<FlowEdge>[]) => {
    const next = applyEdgeChanges(changes, edgesRef.current);
    edgesRef.current = next;
    setEdgesState(next);
  }, []);

  const onNodeDragStop = useCallback(
    (_e: unknown, _node: FlowNode, dragged: FlowNode[]) => {
      let next = nodesRef.current;
      for (const d of dragged) next = reparent(next, d.id);
      if (next !== nodesRef.current) {
        nodesRef.current = next;
        setNodesState(next);
      }
      touch();
    },
    [touch],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      commit((n, e) => ({
        nodes: n,
        edges: addEdge({ id: newId(), source: c.source!, target: c.target!, sourceHandle: c.sourceHandle, targetHandle: c.targetHandle, type: "labeled", data: { label: null, style: null } } as FlowEdge, e.map((x) => ({ ...x, selected: false }))),
      }));
    },
    [commit],
  );

  const updateNode = useCallback(
    (id: string, patch: Partial<CanvasNodeData>) => {
      commit((n, e) => ({ nodes: n.map((x) => (x.id === id ? { ...x, data: { ...x.data, ...patch } } : x)), edges: e }));
    },
    [commit],
  );

  const updateEdge = useCallback(
    (id: string, patch: { label?: string | null; style?: Record<string, unknown> | null }) => {
      commit((n, e) => ({
        nodes: n,
        edges: e.map((x) => (x.id === id ? { ...x, data: { label: x.data?.label ?? null, style: x.data?.style ?? null, ...patch } as FlowEdge["data"] } : x)),
      }));
    },
    [commit],
  );

  const addNode = useCallback(
    (kind: NodeKind, center: { x: number; y: number }, extra: Partial<CanvasNodeData> = {}) => {
      const node: FlowNode = { ...makeNode(kind, center, nodesRef.current, extra), selected: true };
      commit((n, e) => {
        const cleared = n.map((x) => (x.selected ? { ...x, selected: false } : x));
        let list = kind === "frame" ? [node, ...cleared] : [...cleared, node];
        if (kind === "frame") {
          // A new frame takes in the loose items that lie inside it.
          for (const x of cleared) if (x.type !== "frame" && !x.parentId) list = reparent(list, x.id);
        }
        return { nodes: list, edges: e };
      });
      if (TEXT_NODES.includes(kind)) setAutoEditId(node.id);
      return node.id;
    },
    [commit],
  );

  const addRecord = useCallback(
    (rec: PickedRecord, center: { x: number; y: number }) => {
      // The label here is only a placeholder until the server's card arrives with the next save.
      setHintCards((prev) => ({
        ...prev,
        [`${rec.type}/${rec.id}`]: { type: rec.type, id: rec.id, available: true, label: rec.label, status: rec.status ?? null, status_tone: null, summary: rec.summary ?? null, href: null },
      }));
      return addNode("record", center, { record_type: rec.type, record_id: rec.id });
    },
    [addNode],
  );

  const deleteSelection = useCallback(() => {
    const ids = new Set(nodesRef.current.filter((n) => n.selected).map((n) => n.id));
    const edgeIds = new Set(edgesRef.current.filter((e) => e.selected).map((e) => e.id));
    if (ids.size === 0 && edgeIds.size === 0) return;
    commit((n, e) => {
      const out = removeNodes(n, e, ids);
      return { nodes: out.nodes, edges: out.edges.filter((x) => !edgeIds.has(x.id)) };
    });
  }, [commit]);

  const copy = useCallback(() => {
    const c = copySelection(nodesRef.current, edgesRef.current);
    if (c) {
      clipboard = c;
      pasteCount.current = 0;
    }
    return !!c;
  }, []);

  const paste = useCallback(() => {
    if (!clipboard) return;
    pasteCount.current += 1;
    const step = 24 * pasteCount.current;
    const out = pasteClipboard(clipboard, nodesRef.current, { x: step, y: step });
    commit((n, e) => {
      const cleared = n.map((x) => (x.selected ? { ...x, selected: false } : x));
      const frames = out.nodes.filter((x) => x.type === "frame");
      const rest = out.nodes.filter((x) => x.type !== "frame");
      return { nodes: [...frames, ...cleared, ...rest], edges: [...e.map((x) => (x.selected ? { ...x, selected: false } : x)), ...out.edges] };
    });
  }, [commit]);

  const duplicate = useCallback(() => {
    if (copy()) paste();
  }, [copy, paste]);

  const selectAll = useCallback(() => {
    const n = nodesRef.current.map((x) => ({ ...x, selected: true }));
    nodesRef.current = n;
    setNodesState(n);
  }, []);

  const undo = useCallback(() => {
    const snap = history.undo(cleanSnapshot(nodesRef.current, edgesRef.current));
    if (!snap) return;
    setDoc(snap.nodes, snap.edges);
    bumpHistory();
    touch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setDoc, touch]);
  const redo = useCallback(() => {
    const snap = history.redo(cleanSnapshot(nodesRef.current, edgesRef.current));
    if (!snap) return;
    setDoc(snap.nodes, snap.edges);
    bumpHistory();
    touch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setDoc, touch]);

  const frameSelection = useCallback(() => {
    const picked = nodesRef.current.filter((n) => n.selected && n.type !== "frame");
    if (picked.length === 0) return;
    const byId = new Map(nodesRef.current.map((n) => [n.id, n]));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of picked) {
      const p = absolutePosition(n, byId);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + (n.width ?? 200));
      maxY = Math.max(maxY, p.y + (n.height ?? 100));
    }
    const pad = 32;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;
    const frame = makeNode("frame", { x: minX - pad + w / 2, y: minY - pad + h / 2 }, nodesRef.current);
    frame.width = w;
    frame.height = h;
    frame.position = { x: minX - pad, y: minY - pad };
    commit((n, e) => {
      let list = [frame, ...n.map((x) => ({ ...x, selected: false }))];
      for (const p of picked) list = reparent(list, p.id);
      return { nodes: list, edges: e };
    });
    setAutoEditId(frame.id);
  }, [commit]);

  /** Colour of the selected notes and shapes, and of the selected connectors. */
  const setColor = useCallback(
    (color: CanvasColor) => {
      commit((n, e) => ({
        nodes: n.map((x) => (x.selected && (x.type === "note" || x.type === "shape") ? { ...x, data: { ...x.data, style: { ...(x.data.style ?? {}), color } as NodeStyle } } : x)),
        edges: e.map((x) => (x.selected ? { ...x, data: { label: x.data?.label ?? null, style: { ...(x.data?.style ?? {}), color } } } : x)),
      }));
    },
    [commit],
  );
  const setShape = useCallback(
    (shape: ShapeKind) => {
      commit((n, e) => ({ nodes: n.map((x) => (x.selected && x.type === "shape" ? { ...x, data: { ...x.data, style: { ...(x.data.style ?? {}), shape } as NodeStyle } } : x)), edges: e }));
    },
    [commit],
  );
  const setEdgeStyle = useCallback(
    (patch: { dashed?: boolean; arrow?: boolean }) => {
      commit((n, e) => ({ nodes: n, edges: e.map((x) => (x.selected ? { ...x, data: { label: x.data?.label ?? null, style: { ...(x.data?.style ?? {}), ...patch } } } : x)) }));
    },
    [commit],
  );

  return {
    nodes,
    edges,
    nodesRef,
    cards,
    status,
    flush,
    version: version.current,
    onNodesChange,
    onEdgesChange,
    onNodeDragStop,
    onConnect,
    beginGesture,
    updateNode,
    updateEdge,
    addNode,
    addRecord,
    deleteSelection,
    copy,
    paste,
    duplicate,
    selectAll,
    undo,
    redo,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    frameSelection,
    setColor,
    setShape,
    setEdgeStyle,
    autoEditId,
    clearAutoEdit,
  };
}
