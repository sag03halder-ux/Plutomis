/**
 * Canvas API client. The workspace travels in the x-workspace-id header (see ./http.ts).
 * Record cards (label, status, link) are resolved by the server on every read; this file never invents them.
 */

import { apiJson, ApiError } from "./http";

export type NodeKind = "note" | "text" | "shape" | "frame" | "record" | "image_url_placeholder";
export type CanvasColor = "yellow" | "blue" | "green" | "pink" | "purple" | "orange" | "gray";
export type ShapeKind = "rectangle" | "ellipse" | "diamond";

export interface NodeStyle {
  color?: CanvasColor;
  shape?: ShapeKind;
  fontSize?: number;
  url?: string;
}
export interface EdgeStyle {
  color?: CanvasColor;
  dashed?: boolean;
  arrow?: boolean;
}

export interface CanvasNodeDto {
  id: string;
  kind: NodeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  parent_id: string | null;
  style: NodeStyle | null;
  text_md: string | null;
  record_type: string | null;
  record_id: string | null;
}

export interface CanvasEdgeDto {
  id: string;
  source_node: string;
  target_node: string;
  source_handle: string | null;
  target_handle: string | null;
  label: string | null;
  style: EdgeStyle | null;
}

export type CardTone = "green" | "amber" | "red" | "blue" | "slate";

export interface CanvasCard {
  type: string;
  id: string;
  available: boolean;
  label: string;
  status: string | null;
  status_tone: CardTone | null;
  summary: string | null;
  href: string | null;
}

export interface CanvasSummary {
  id: string;
  title: string;
  description: string | null;
  created_by: string;
  visibility: "workspace" | "private";
  version: number;
  archived_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface CanvasListItem extends CanvasSummary {
  node_count: number;
  record_count: number;
  preview: { kind: NodeKind; x: number; y: number; width: number; height: number; color: CanvasColor | null }[];
}

export type ProposalOp =
  | { op: "add_node"; temp_id: string; kind: string; x: number; y: number; text_md?: string; record_type?: string; record_id?: string }
  | { op: "move_node"; node_id: string; x: number; y: number }
  | { op: "update_node"; node_id: string; text_md?: string }
  | { op: "connect"; source: string; target: string; label?: string };

export interface CanvasProposal {
  id: string;
  base_version: number;
  stale: boolean;
  operations: ProposalOp[];
  reason: string | null;
  created_at: string | null;
}

export interface CanvasDetail {
  canvas: CanvasSummary;
  nodes: CanvasNodeDto[];
  edges: CanvasEdgeDto[];
  /** keyed "type/id" */
  cards: Record<string, CanvasCard>;
  proposals: CanvasProposal[];
}

export interface SaveBatch {
  base_version: number;
  nodes: { upsert: CanvasNodeDto[]; delete: string[] };
  edges: { upsert: CanvasEdgeDto[]; delete: string[] };
}

export interface SaveResult {
  version: number;
  saved_at: string;
  cards: Record<string, CanvasCard>;
}

/** The server said the board changed since it was opened (HTTP 409, code "stale"). */
export class StaleCanvasError extends Error {
  readonly currentVersion: number | null;
  constructor(currentVersion: number | null) {
    super("This canvas changed since you opened it");
    this.name = "StaleCanvasError";
    this.currentVersion = currentVersion;
  }
}

const base = "/api/v1/canvases";
const enc = encodeURIComponent;

export async function listCanvases(archived: boolean, signal?: AbortSignal): Promise<CanvasListItem[]> {
  const res = await apiJson<{ canvases: CanvasListItem[] }>(`${base}?archived=${archived ? 1 : 0}`, { signal });
  return res.canvases ?? [];
}

export async function createCanvas(input: { title?: string; description?: string | null; visibility?: "workspace" | "private" } = {}): Promise<CanvasSummary> {
  return (await apiJson<{ canvas: CanvasSummary }>(base, { method: "POST", body: input })).canvas;
}

export async function getCanvas(id: string, signal?: AbortSignal): Promise<CanvasDetail> {
  return apiJson<CanvasDetail>(`${base}/${enc(id)}`, { signal });
}

export async function updateCanvas(id: string, patch: { title?: string; description?: string | null; visibility?: "workspace" | "private" }): Promise<CanvasSummary> {
  return (await apiJson<{ canvas: CanvasSummary }>(`${base}/${enc(id)}`, { method: "PATCH", body: patch })).canvas;
}

export async function duplicateCanvas(id: string): Promise<CanvasSummary> {
  return (await apiJson<{ canvas: CanvasSummary }>(`${base}/${enc(id)}/duplicate`, { method: "POST", body: {} })).canvas;
}

export async function archiveCanvas(id: string, archived: boolean): Promise<CanvasSummary> {
  return (await apiJson<{ canvas: CanvasSummary }>(`${base}/${enc(id)}/archive`, { method: "POST", body: { archived } })).canvas;
}

export async function deleteCanvas(id: string): Promise<void> {
  await apiJson(`${base}/${enc(id)}`, { method: "DELETE" });
}

/** One request for any number of changed nodes and connectors. Throws StaleCanvasError on 409. */
export async function saveCanvas(id: string, batch: SaveBatch, signal?: AbortSignal): Promise<SaveResult> {
  try {
    return await apiJson<SaveResult>(`${base}/${enc(id)}/save`, { method: "POST", body: batch, signal });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && /changed since/i.test(err.message)) {
      throw new StaleCanvasError(null);
    }
    throw err;
  }
}

export async function acceptProposal(canvasId: string, proposalId: string): Promise<{ version: number }> {
  return apiJson(`${base}/${enc(canvasId)}/proposals/${enc(proposalId)}/accept`, { method: "POST", body: {} });
}

export async function rejectProposal(canvasId: string, proposalId: string): Promise<void> {
  await apiJson(`${base}/${enc(canvasId)}/proposals/${enc(proposalId)}/reject`, { method: "POST", body: {} });
}
