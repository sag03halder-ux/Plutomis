import { describe, expect, it } from "vitest";
import {
  History,
  applySent,
  buildBatch,
  cleanSnapshot,
  copySelection,
  dtoToFlowEdge,
  dtoToFlowNode,
  fingerprintEdges,
  fingerprintNodes,
  flowNodeToDto,
  frameAt,
  makeNode,
  pasteClipboard,
  removeNodes,
  reparent,
  serializeRefText,
  snap,
  sortForFlow,
  splitRefs,
  type FlowEdge,
  type FlowNode,
} from "../canvas/model";
import type { CanvasEdgeDto, CanvasNodeDto } from "@/lib/api/canvas-api";

const dto = (id: string, over: Partial<CanvasNodeDto> = {}): CanvasNodeDto => ({
  id, kind: "note", x: 0, y: 0, width: 200, height: 100, z: 1, parent_id: null, style: null, text_md: null, record_type: null, record_id: null, ...over,
});
const edgeDto = (id: string, a: string, b: string): CanvasEdgeDto => ({ id, source_node: a, target_node: b, source_handle: null, target_handle: null, label: null, style: null });

describe("conversion", () => {
  it("round-trips a node through React Flow", () => {
    const d = dto("a", { x: 10.123, style: { color: "blue" }, text_md: "hi", parent_id: "f" });
    const back = flowNodeToDto(dtoToFlowNode(d));
    expect(back).toEqual({ ...d, x: 10.12 });
  });
  it("a record node keeps only its type and id", () => {
    const n = dtoToFlowNode(dto("r", { kind: "record", record_type: "campaign", record_id: "c1" }));
    n.data.text_md = "client text";
    expect(flowNodeToDto(n)).toMatchObject({ text_md: null, record_type: "campaign", record_id: "c1" });
    const note = dtoToFlowNode(dto("n", { record_type: "campaign", record_id: "c1" }));
    expect(flowNodeToDto(note)).toMatchObject({ record_type: null, record_id: null });
  });
  it("puts frames before their children", () => {
    const sorted = sortForFlow([dtoToFlowNode(dto("a", { parent_id: "f" })), dtoToFlowNode(dto("f", { kind: "frame" }))]);
    expect(sorted.map((n) => n.id)).toEqual(["f", "a"]);
  });
});

describe("buildBatch", () => {
  const nodes = [dtoToFlowNode(dto("a")), dtoToFlowNode(dto("b", { x: 50 }))];
  const edges = [dtoToFlowEdge(edgeDto("e1", "a", "b"))];
  const savedN = fingerprintNodes(nodes);
  const savedE = fingerprintEdges(edges);

  it("returns null when nothing changed", () => {
    expect(buildBatch(3, savedN, savedE, nodes, edges)).toBeNull();
  });
  it("moving 30 nodes is one batch with 30 upserts", () => {
    const many = Array.from({ length: 30 }, (_, i) => dtoToFlowNode(dto("n" + i)));
    const saved = fingerprintNodes(many);
    const moved = many.map((n) => ({ ...n, position: { x: n.position.x + 16, y: 0 } }));
    const out = buildBatch(7, saved, new Map(), moved, [])!;
    expect(out.batch.base_version).toBe(7);
    expect(out.batch.nodes.upsert).toHaveLength(30);
    expect(out.batch.nodes.delete).toEqual([]);
  });
  it("sends only what changed, plus deletions", () => {
    const moved = [{ ...nodes[0]!, position: { x: 5, y: 5 } }];
    const out = buildBatch(1, savedN, savedE, moved, [])!;
    expect(out.batch.nodes.upsert.map((n) => n.id)).toEqual(["a"]);
    expect(out.batch.nodes.delete).toEqual(["b"]);
    expect(out.batch.edges.delete).toEqual(["e1"]);
    expect(out.batch.edges.upsert).toEqual([]);
  });
  it("never sends a connector whose node is gone", () => {
    const out = buildBatch(1, savedN, new Map(), [nodes[0]!], [edges[0]!])!;
    expect(out.batch.edges.upsert).toEqual([]);
  });
  it("after a save the sent items are the new baseline", () => {
    const moved = [{ ...nodes[0]!, position: { x: 5, y: 5 } }, nodes[1]!];
    const out = buildBatch(1, savedN, savedE, moved, edges)!;
    const next = applySent(savedN, out.nodePrints, out.batch.nodes.upsert.map((n) => n.id), out.batch.nodes.delete);
    expect(buildBatch(2, next, savedE, moved, edges)).toBeNull();
  });
  it("an edit made while a save was in flight is still pending afterwards", () => {
    const sentState = [{ ...nodes[0]!, position: { x: 5, y: 5 } }, nodes[1]!];
    const out = buildBatch(1, savedN, savedE, sentState, edges)!;
    const next = applySent(savedN, out.nodePrints, ["a"], []);
    const later = [{ ...sentState[0]!, position: { x: 9, y: 9 } }, nodes[1]!];
    expect(buildBatch(2, next, savedE, later, edges)!.batch.nodes.upsert.map((n) => n.id)).toEqual(["a"]);
  });
});

describe("history", () => {
  const snap1 = cleanSnapshot([dtoToFlowNode(dto("a"))], []);
  const snap2 = cleanSnapshot([dtoToFlowNode(dto("a")), dtoToFlowNode(dto("b"))], []);
  it("undoes and redoes, and a new change clears redo", () => {
    const h = new History();
    expect(h.canUndo).toBe(false);
    h.push(snap1);
    expect(h.undo(snap2)).toBe(snap1);
    expect(h.canRedo).toBe(true);
    expect(h.redo(snap1)).toBe(snap2);
    h.undo(snap2);
    h.push(snap2);
    expect(h.canRedo).toBe(false);
  });
  it("keeps at most the limit", () => {
    const h = new History(3);
    for (let i = 0; i < 10; i++) h.push(snap1);
    let n = 0;
    while (h.undo(snap2)) n++;
    expect(n).toBe(3);
  });
  it("snapshots drop selection", () => {
    const sel = { ...dtoToFlowNode(dto("a")), selected: true };
    expect(cleanSnapshot([sel], []).nodes[0]!.selected).toBe(false);
  });
});

describe("frames", () => {
  const frame = dtoToFlowNode(dto("f", { kind: "frame", x: 100, y: 100, width: 400, height: 300 }));
  it("finds the frame under a node's centre and reparents with the position kept", () => {
    const inside = dtoToFlowNode(dto("a", { x: 150, y: 150, width: 100, height: 50 }));
    expect(frameAt(inside, [frame, inside])?.id).toBe("f");
    const out = reparent([frame, inside], "a");
    const a = out.find((n) => n.id === "a")!;
    expect(a.parentId).toBe("f");
    expect(a.position).toEqual({ x: 50, y: 50 });
  });
  it("takes a node out of its frame when dropped outside, keeping its place on the board", () => {
    const child = dtoToFlowNode(dto("a", { x: 900, y: 900, parent_id: "f" }));
    const out = reparent([frame, child], "a").find((n) => n.id === "a")!;
    expect(out.parentId).toBeUndefined();
    expect(out.position).toEqual({ x: 1000, y: 1000 });
  });
  it("deleting a frame frees its children where they were", () => {
    const child = dtoToFlowNode(dto("a", { x: 10, y: 20, parent_id: "f" }));
    const e = dtoToFlowEdge(edgeDto("e", "a", "f"));
    const out = removeNodes([frame, child], [e], new Set(["f"]));
    expect(out.nodes).toHaveLength(1);
    expect(out.nodes[0]!.parentId).toBeUndefined();
    expect(out.nodes[0]!.position).toEqual({ x: 110, y: 120 });
    expect(out.edges).toEqual([]);
  });
  it("a frame cannot be dropped into a frame", () => {
    expect(reparent([frame], "f")).toEqual([frame]);
  });
});

describe("copy and paste", () => {
  it("copies selected nodes, a selected frame's children and the connectors between them", () => {
    const f = { ...dtoToFlowNode(dto("f", { kind: "frame" })), selected: true };
    const kid = dtoToFlowNode(dto("k", { parent_id: "f" }));
    const other = dtoToFlowNode(dto("o"));
    const edges: FlowEdge[] = [dtoToFlowEdge(edgeDto("e1", "f", "k")), dtoToFlowEdge(edgeDto("e2", "k", "o"))];
    const clip = copySelection([f, kid, other], edges)!;
    expect(clip.nodes.map((n) => n.id).sort()).toEqual(["f", "k"]);
    expect(clip.edges.map((e) => e.id)).toEqual(["e1"]);
    expect(copySelection([kid], [])).toBeNull();
  });
  it("pastes with new ids, an offset, and rewired parents and connectors", () => {
    const f = { ...dtoToFlowNode(dto("f", { kind: "frame", x: 100, y: 100 })), selected: true };
    const kid = dtoToFlowNode(dto("k", { parent_id: "f", x: 10, y: 10 }));
    const clip = copySelection([f, kid], [dtoToFlowEdge(edgeDto("e1", "f", "k"))])!;
    let i = 0;
    const out = pasteClipboard(clip, [f, kid], { x: 24, y: 24 }, () => "new" + ++i);
    const nf = out.nodes.find((n) => n.type === "frame")!;
    const nk = out.nodes.find((n) => n.type !== "frame")!;
    expect(nf.id).not.toBe("f");
    expect(nf.position).toEqual({ x: 124, y: 124 });
    expect(nk.parentId).toBe(nf.id);
    expect(nk.position).toEqual({ x: 10, y: 10 });
    expect(out.edges[0]).toMatchObject({ source: nf.id, target: nk.id });
    expect(out.edges[0]!.id).not.toBe("e1");
  });
  it("a child copied without its frame lands at its board position", () => {
    const f = dtoToFlowNode(dto("f", { kind: "frame", x: 100, y: 100 }));
    const kid = { ...dtoToFlowNode(dto("k", { parent_id: "f", x: 10, y: 10 })), selected: true };
    const clip = copySelection([f, kid], [])!;
    const out = pasteClipboard(clip, [f, kid], { x: 24, y: 24 }, () => "z");
    expect(out.nodes[0]!.parentId).toBeUndefined();
    expect(out.nodes[0]!.position).toEqual({ x: 134, y: 134 });
  });
});

describe("references in text", () => {
  it("splits text and references and escapes labels", () => {
    const text = `Plan for ${serializeRefText("Q1 [beta]", "campaign", "c1")} and more`;
    expect(splitRefs(text)).toEqual([
      { kind: "text", text: "Plan for " },
      { kind: "ref", type: "campaign", id: "c1", label: "Q1 [beta]" },
      { kind: "text", text: " and more" },
    ]);
    expect(splitRefs("no refs")).toEqual([{ kind: "text", text: "no refs" }]);
  });
});

describe("new nodes and snapping", () => {
  it("centres on the click, frames sit behind and notes on top", () => {
    const existing: FlowNode[] = [dtoToFlowNode(dto("a", { z: 4 }))];
    const note = makeNode("note", { x: 200, y: 200 }, existing);
    expect(note.position).toEqual({ x: 200 - 104, y: 200 - 72 });
    expect(note.data.z).toBe(5);
    expect(note.data.style).toEqual({ color: "yellow" });
    expect(makeNode("frame", { x: 0, y: 0 }, existing).data.z).toBeLessThan(0);
  });
  it("snaps to the grid only when asked", () => {
    expect(snap(23, true)).toBe(16);
    expect(snap(25, true)).toBe(32);
    expect(snap(23, false)).toBe(23);
  });
});
