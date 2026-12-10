/**
 * The server converts content_json to and from Yjs with its own copy of the editor schema (api-server lib/doc-yjs.ts). This test
 * builds the schema from the REAL editor extensions and checks the shared fixture comes out exactly as the server's normal
 * form: if either side changes a node, a mark, an attribute or a default without the other, this fails.
 */
import fs from "node:fs";
import path from "node:path";
import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { buildDocExtensions } from "../../components/docs/extensions";
import { buildLiveExtensions } from "../../components/docs/live-extensions";

const fixtures = path.resolve(__dirname, "../../../../appwrite-functions/api-server/src/tests/fixtures");
const fixture = JSON.parse(fs.readFileSync(path.join(fixtures, "live-doc-all-nodes.json"), "utf8"));
const normalized = JSON.parse(fs.readFileSync(path.join(fixtures, "live-doc-all-nodes.normalized.json"), "utf8"));

describe("editor schema vs the server's copy", () => {
  const schema = getSchema(buildDocExtensions({ getMembers: () => [] }, ""));

  it("the real editor schema normalises the shared fixture to the server's normal form", () => {
    const node = schema.nodeFromJSON(fixture);
    node.check();
    expect(node.toJSON()).toEqual(normalized);
  });

  it("the real editor schema round trips the fixture through a Y.Doc to the same normal form", () => {
    const ydoc = new Y.Doc();
    prosemirrorJSONToYXmlFragment(schema, fixture, ydoc.getXmlFragment("default"));
    expect(yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment("default"), schema).toJSON()).toEqual(normalized);
  });

  it("the live editor adds collaboration without changing the schema", () => {
    const ydoc = new Y.Doc();
    const binding = { ydoc, provider: { awareness: {} }, user: { name: "x" } };
    const withLive = getSchema(buildDocExtensions({ getMembers: () => [] }, "", binding, buildLiveExtensions(binding)));
    expect(Object.keys(withLive.nodes)).toEqual(Object.keys(schema.nodes));
    expect(Object.keys(withLive.marks)).toEqual(Object.keys(schema.marks));
  });
});
