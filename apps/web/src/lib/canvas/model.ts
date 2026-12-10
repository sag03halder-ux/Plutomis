/**
 * The canvas editor's model: conversion between the server's rows (DTOs) and React Flow's nodes and edges, the diff
 * that turns "what the server has" and "what is on screen" into one save batch, undo history, and copy/paste.
 * Pure functions, no React, so they are unit tested.
 *
 * Positions: a node inside a frame stores its position RELATIVE to the frame (the same as React Flow's parentId),
 * every other node stores board coordinates.
 */

import type { Edge, Node } from "@xyflow/react";
import type { CanvasColor, CanvasEdgeDto, CanvasNodeDto, EdgeStyle, NodeKind, NodeStyle, SaveBatch } from "@/lib/api/canvas-api";

export const GRID = 16;
export const MAX_HISTORY = 100;

export const NODE_SIZE: Record<NodeKind, { w: number; h: number }> = {
  note: { w: 208, h: 144 },
  text: { w: 240, h: 40 },
  shape: { w: 160, h: 96 },
  frame: { w: 480, h: 320 },
  record: { w: 272, h: 104 },
  image_url_placeholder: { w: 208, h: 144 },
};

export const COLORS: CanvasColor[] = ["gray", "yellow", "orange", "pink", "purple", "blue", "green"];

export interface CanvasNodeData extends Record<string, unknown> {
  style: NodeStyle | null;
  text_md: string | null;
  record_type: string | null;
  record_id: string | null;
  z: number;
}
export type FlowNode = Node<CanvasNodeData>;

export interface CanvasEdgeData extends Record<string, unknown> {
  label: string | null;
  style: EdgeStyle | null;
}
export type FlowEdge = Edge<CanvasEdgeData>;

const round = (n: number) => Math.round(n * 100) / 100;

export function newId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return "id" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// ---------------------------------------------------------------------------
// DTO <-> React Flow
// ---------------------------------------------------------------------------

export function dtoToFlowNode(dto: CanvasNodeDto): FlowNode {
  return {
    id: dto.id,
    type: dto.kind,
    position: { x: dto.x, y: dto.y },
    width: dto.width,
    height: dto.height,
    zIndex: dto.z,
    ...(dto.parent_id ? { parentId: dto.parent_id } : {}),
    data: { style: dto.style, text_md: dto.text_md, record_type: dto.record_type, record_id: dto.record_id, z: dto.z },
  };
}

export function flowNodeToDto(node: FlowNode): CanvasNodeDto {
  const kind = (node.type ?? "note") as NodeKind;
  const size = NODE_SIZE[kind] ?? NODE_SIZE.note;
  return {
    id: node.id,
    kind,
    x: round(node.position.x),
    y: round(node.position.y),
    width: round(node.width ?? node.measured?.width ?? size.w),
    height: round(node.height ?? node.measured?.height ?? size.h),
    z: node.data.z ?? 0,
    parent_id: node.parentId ?? null,
    style: node.data.style && Object.keys(node.data.style).length > 0 ? node.data.style : null,
    text_md: kind === "record" ? null : node.data.text_md ?? null,
    record_type: kind === "record" ? node.data.record_type : null,
    record_id: kind === "record" ? node.data.record_id : null,
  };
}

export function dtoToFlowEdge(dto: CanvasEdgeDto): FlowEdge {
  return {
    id: dto.id,
    source: dto.source_node,
    target: dto.target_node,
    sourceHandle: dto.source_handle ?? undefined,
    targetHandle: dto.target_handle ?? undefined,
    type: "labeled",
    data: { label: dto.label, style: dto.style },
  };
}

export function flowEdgeToDto(edge: FlowEdge): CanvasEdgeDto {
  return {
    id: edge.id,
    source_node: edge.source,
    target_node: edge.target,
    source_handle: edge.sourceHandle ?? null,
    target_handle: edge.targetHandle ?? null,
    label: edge.data?.label ? edge.data.label : null,
    style: edge.data?.style && Object.keys(edge.data.style).length > 0 ? edge.data.style : null,
  };
}

/** React Flow needs a parent before its children. Frames go first. */
export function sortForFlow(nodes: FlowNode[]): FlowNode[] {
  return [...nodes.filter((n) => n.type === "frame"), ...nodes.filter((n) => n.type !== "frame")];
}

export function selectedNodeIds(nodes: FlowNode[]): string[] {
  return nodes.filter((n) => n.selected).map((n) => n.id);
}

// ---------------------------------------------------------------------------
// Diff: what must be sent
// ---------------------------------------------------------------------------

export type Fingerprints = Map<string, string>;

export const fingerprintNodes = (nodes: FlowNode[]): Fingerprints => new Map(nodes.map((n) => [n.id, JSON.stringify(flowNodeToDto(n))]));
export const fingerprintEdges = (edges: FlowEdge[]): Fingerprints => new Map(edges.map((e) => [e.id, JSON.stringify(flowEdgeToDto(e))]));

export interface PendingBatch {
  batch: SaveBatch;
  nodePrints: Fingerprints;
  edgePrints: Fingerprints;
}

/**
 * Everything that differs between what the server holds (`savedNodes`, `savedEdges`) and what is on screen, as ONE batch.
 * Returns null when nothing differs. A node whose parent frame changed is already part of the diff because its own
 * parent_id or position changed.
 */
export function buildBatch(
  baseVersion: number,
  savedNodes: Fingerprints,
  savedEdges: Fingerprints,
  nodes: FlowNode[],
  edges: FlowEdge[],
): PendingBatch | null {
  const nodePrints = fingerprintNodes(nodes);
  const edgePrints = fingerprintEdges(edges);
  const nodeUpsert = nodes.filter((n) => savedNodes.get(n.id) !== nodePrints.get(n.id)).map(flowNodeToDto);
  const nodeDelete = [...savedNodes.keys()].filter((id) => !nodePrints.has(id));
  const nodeIds = new Set(nodes.map((n) => n.id));
  // A connector whose end vanished is dropped with the node by the server; do not send it.
  const edgeUpsert = edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target) && savedEdges.get(e.id) !== edgePrints.get(e.id)).map(flowEdgeToDto);
  const edgeDelete = [...savedEdges.keys()].filter((id) => !edgePrints.has(id));
  if (nodeUpsert.length + nodeDelete.length + edgeUpsert.length + edgeDelete.length === 0) return null;
  return {
    batch: { base_version: baseVersion, nodes: { upsert: nodeUpsert, delete: nodeDelete }, edges: { upsert: edgeUpsert, delete: edgeDelete } },
    nodePrints,
    edgePrints,
  };
}

/** What the server holds after a batch succeeded, assuming it held `saved` before. */
export function applySent(saved: Fingerprints, prints: Fingerprints, upsertIds: string[], deleteIds: string[]): Fingerprints {
  const next = new Map(saved);
  for (const id of deleteIds) next.delete(id);
  for (const id of upsertIds) {
    const p = prints.get(id);
    if (p !== undefined) next.set(id, p);
  }
  return next;
}

// ---------------------------------------------------------------------------
// Undo and redo (local only)
// ---------------------------------------------------------------------------

export interface Snapshot {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** Selection and drag state are not part of history. */
export function cleanSnapshot(nodes: FlowNode[], edges: FlowEdge[]): Snapshot {
  return {
    nodes: nodes.map((n) => ({ ...n, selected: false, dragging: false, measured: undefined })),
    edges: edges.map((e) => ({ ...e, selected: false })),
  };
}

export class History {
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  constructor(private readonly limit = MAX_HISTORY) {}

  /** Call BEFORE a change, with the state the change starts from. */
  push(snapshot: Snapshot): void {
    this.past.push(snapshot);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  undo(current: Snapshot): Snapshot | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(current);
    return prev;
  }
  redo(current: Snapshot): Snapshot | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(current);
    return next;
  }
  clear(): void {
    this.past = [];
    this.future = [];
  }
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

export function absolutePosition(node: FlowNode, byId: Map<string, FlowNode>): { x: number; y: number } {
  const parent = node.parentId ? byId.get(node.parentId) : undefined;
  return { x: node.position.x + (parent?.position.x ?? 0), y: node.position.y + (parent?.position.y ?? 0) };
}

/** The frame whose area holds the centre of `node`, if any (never the node itself). */
export function frameAt(node: FlowNode, nodes: FlowNode[]): FlowNode | null {
  if (node.type === "frame") return null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const abs = absolutePosition(node, byId);
  const cx = abs.x + (node.width ?? NODE_SIZE[(node.type ?? "note") as NodeKind]?.w ?? 0) / 2;
  const cy = abs.y + (node.height ?? NODE_SIZE[(node.type ?? "note") as NodeKind]?.h ?? 0) / 2;
  let best: FlowNode | null = null;
  for (const f of nodes) {
    if (f.type !== "frame" || f.id === node.id) continue;
    const w = f.width ?? NODE_SIZE.frame.w;
    const h = f.height ?? NODE_SIZE.frame.h;
    if (cx >= f.position.x && cx <= f.position.x + w && cy >= f.position.y && cy <= f.position.y + h) best = f;
  }
  return best;
}

/** Puts a node into the frame it was dropped on (or out of its frame), keeping it where it is on screen. */
export function reparent(nodes: FlowNode[], id: string): FlowNode[] {
  const node = nodes.find((n) => n.id === id);
  if (!node || node.type === "frame") return nodes;
  const target = frameAt(node, nodes);
  if ((target?.id ?? null) === (node.parentId ?? null)) return nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const abs = absolutePosition(node, byId);
  return nodes.map((n) => {
    if (n.id !== id) return n;
    const { parentId: _drop, ...rest } = n;
    return target ? { ...rest, parentId: target.id, position: { x: abs.x - target.position.x, y: abs.y - target.position.y } } : { ...rest, position: abs };
  });
}

/** Removes nodes; children of a removed frame stay where they are on the board. Connectors to removed nodes go too. */
export function removeNodes(nodes: FlowNode[], edges: FlowEdge[], ids: Set<string>): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kept = nodes
    .filter((n) => !ids.has(n.id))
    .map((n) => {
      if (n.parentId && ids.has(n.parentId)) {
        const { parentId: _drop, ...rest } = n;
        return { ...rest, position: absolutePosition(n, byId) } as FlowNode;
      }
      return n;
    });
  return { nodes: kept, edges: edges.filter((e) => !ids.has(e.source) && !ids.has(e.target)) };
}

// ---------------------------------------------------------------------------
// Copy and paste
// ---------------------------------------------------------------------------

export interface Clipboard {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** Selected nodes, the children of selected frames, and the connectors that lie entirely inside the set. */
export function copySelection(nodes: FlowNode[], edges: FlowEdge[]): Clipboard | null {
  const chosen = new Set(nodes.filter((n) => n.selected).map((n) => n.id));
  if (chosen.size === 0) return null;
  for (const n of nodes) if (n.parentId && chosen.has(n.parentId)) chosen.add(n.id);
  const picked = nodes.filter((n) => chosen.has(n.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return {
    nodes: picked.map((n) => {
      const copy: FlowNode = { ...n, selected: false, dragging: false, measured: undefined, data: { ...n.data } };
      if (n.parentId && !chosen.has(n.parentId)) {
        // Its frame is not part of the copy: keep it where it is on the board.
        delete copy.parentId;
        copy.position = absolutePosition(n, byId);
      }
      return copy;
    }),
    edges: edges.filter((e) => chosen.has(e.source) && chosen.has(e.target)).map((e) => ({ ...e, selected: false })),
  };
}

/** New copies with fresh ids, shifted by `offset`; copies are selected. A child whose frame was not copied is placed at board position. */
export function pasteClipboard(
  clip: Clipboard,
  existing: FlowNode[],
  offset: { x: number; y: number },
  makeId: () => string = newId,
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const ids = new Map(clip.nodes.map((n) => [n.id, makeId()]));
  const clipById = new Map(clip.nodes.map((n) => [n.id, n]));
  const maxZ = existing.reduce((m, n) => Math.max(m, n.data.z ?? 0), 0);
  let z = maxZ;
  const nodes: FlowNode[] = clip.nodes.map((n) => {
    const copiedParent = n.parentId && ids.has(n.parentId) ? ids.get(n.parentId)! : null;
    const orphanPos = n.parentId && !copiedParent ? absolutePosition(n, clipById) : n.position;
    const position = copiedParent ? n.position : { x: orphanPos.x + offset.x, y: orphanPos.y + offset.y };
    const { parentId: _drop, ...rest } = n;
    const zNext = n.type === "frame" ? n.data.z : ++z;
    return {
      ...rest,
      id: ids.get(n.id)!,
      position,
      selected: !copiedParent,
      zIndex: zNext,
      data: { ...n.data, z: zNext },
      ...(copiedParent ? { parentId: copiedParent } : {}),
    } as FlowNode;
  });
  const edges: FlowEdge[] = clip.edges.map((e) => ({ ...e, id: makeId(), source: ids.get(e.source)!, target: ids.get(e.target)!, selected: false }));
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// Text with references: [Label](gp:type/id)
// ---------------------------------------------------------------------------

export type TextPart = { kind: "text"; text: string } | { kind: "ref"; type: string; id: string; label: string };

const REF = /\[((?:\\.|[^\\[\]])*)\]\(gp:([a-z_]+)\/([A-Za-z0-9_.:~-]{1,128})\)/g;

/** Splits stored text into plain text and references. The label is only a cache: render it from the resolved card. */
export function splitRefs(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(REF)) {
    const start = m.index ?? 0;
    if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
    parts.push({ kind: "ref", type: m[2]!, id: m[3]!, label: m[1]!.replace(/\\([\\[\]])/g, "$1") });
    last = start + m[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}

export function serializeRefText(label: string, type: string, id: string): string {
  const safe = label.replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, " ");
  return `[${safe}](gp:${type}/${id})`;
}

export function nextZ(nodes: FlowNode[]): number {
  return nodes.reduce((m, n) => Math.max(m, n.data.z ?? 0), 0) + 1;
}
export function frameZ(nodes: FlowNode[]): number {
  return nodes.reduce((m, n) => Math.min(m, n.data.z ?? 0), 0) - 1;
}

export function snap(value: number, on: boolean): number {
  return on ? Math.round(value / GRID) * GRID : value;
}

/** A new node at a board position. Frames sit behind everything; other nodes on top. */
export function makeNode(kind: NodeKind, position: { x: number; y: number }, existing: FlowNode[], extra: Partial<CanvasNodeData> = {}): FlowNode {
  const size = NODE_SIZE[kind];
  const z = kind === "frame" ? frameZ(existing) : nextZ(existing);
  const base: CanvasNodeData = { style: null, text_md: null, record_type: null, record_id: null, z };
  if (kind === "note") base.style = { color: "yellow" };
  if (kind === "shape") base.style = { shape: "rectangle", color: "gray" };
  return {
    id: newId(),
    type: kind,
    position: { x: position.x - size.w / 2, y: position.y - size.h / 2 },
    width: size.w,
    height: size.h,
    zIndex: z,
    data: { ...base, ...extra },
  };
}
