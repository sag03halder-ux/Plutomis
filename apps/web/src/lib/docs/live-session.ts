/**
 * Creates the live connection of one doc: the Y.Doc and its provider. A module of its own so that yjs, y-protocols and the provider
 * are downloaded only when a doc goes live; the autosave editor never loads them.
 */
import * as Y from "yjs";
import { LiveProvider, type LiveTicket } from "./live-provider";

export interface LiveSession {
  provider: LiveProvider;
  ydoc: Y.Doc;
}

export function createLiveSession(opts: { docId: string; getTicket: () => Promise<LiveTicket>; buildUrl: (t: LiveTicket) => string }): LiveSession {
  const ydoc = new Y.Doc();
  return { ydoc, provider: new LiveProvider({ docId: opts.docId, ydoc, getTicket: opts.getTicket, buildUrl: opts.buildUrl }) };
}
