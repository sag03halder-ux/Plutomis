import { createContext, useContext } from "react";
import type { CanvasCard } from "@/lib/api/canvas-api";
import type { CanvasNodeData } from "@/lib/canvas/model";

export type PickMode = "card" | "link";

export interface PickedRecord {
  type: string;
  id: string;
  label: string;
  status?: string | null;
  summary?: string | null;
  href?: string | null;
}

export interface CanvasEditorApi {
  readOnly: boolean;
  /** keyed "type/id"; resolved by the server, a hint only until the next save response */
  cards: Record<string, CanvasCard>;
  /** change a node's data (text, style) as one undoable step */
  updateNode: (id: string, patch: Partial<CanvasNodeData>) => void;
  updateEdge: (id: string, patch: { label?: string | null; style?: Record<string, unknown> | null }) => void;
  /** call before a drag or resize starts so it can be undone */
  beginGesture: () => void;
  /** open the record picker; resolves with the pick, or null if it was closed */
  pickRecord: (mode: PickMode) => Promise<PickedRecord | null>;
  /** node id that should open its text editor right now (a node just created) */
  autoEditId: string | null;
  clearAutoEdit: () => void;
  open: (href: string) => void;
}

export const CanvasEditorContext = createContext<CanvasEditorApi | null>(null);

export function useCanvasEditorApi(): CanvasEditorApi {
  const ctx = useContext(CanvasEditorContext);
  if (!ctx) throw new Error("useCanvasEditorApi must be used inside the canvas editor");
  return ctx;
}
