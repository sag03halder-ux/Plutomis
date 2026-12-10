/**
 * Presence helpers for live docs: who is in the doc, from the Yjs awareness states the server stamped.
 * A person with two tabs open counts once. Colours are slots 0..5 that map to design tokens (doc-editor.css, `data-presence`).
 */
import type { Awareness } from "y-protocols/awareness";

export const PRESENCE_SLOTS = 6;

/** The CSS colour (a token) of a presence slot, for inline styles. */
export const presenceColor = (slot: number | undefined | null) => `hsl(var(--presence-${Number.isInteger(slot) ? ((slot as number) % PRESENCE_SLOTS + PRESENCE_SLOTS) % PRESENCE_SLOTS : 0}))`;

export interface PresenceUser {
  id: string;
  name: string;
  colorIndex: number;
  mode: "edit" | "view";
  self: boolean;
  clientIds: number[];
}

/** Everyone currently in the doc, this person first, then editors before viewers, then by name. */
export function presenceUsers(
  awareness: Awareness,
  selfUserId: string | null,
  selfClientId: number,
  identity?: { id: string; name: string; colorIndex: number; mode: "edit" | "view" } | null,
): PresenceUser[] {
  const byId = new Map<string, PresenceUser>();
  // The server never echoes a connection's own presence back, so this person comes from the identity message.
  if (identity) byId.set(identity.id, { id: identity.id, name: identity.name || "You", colorIndex: identity.colorIndex, mode: identity.mode, self: true, clientIds: [selfClientId] });
  awareness.getStates().forEach((raw, clientId) => {
    if (clientId === selfClientId && identity) return;
    const state = raw as { user?: { id?: unknown; name?: unknown; colorIndex?: unknown }; mode?: unknown } | null;
    const u = state?.user;
    if (!u || typeof u.id !== "string") return; // a client that has not been stamped by the server yet is not shown
    const mode = state?.mode === "view" ? "view" : "edit";
    const have = byId.get(u.id);
    if (have) {
      have.clientIds.push(clientId);
      if (mode === "edit") have.mode = "edit";
      if (clientId === selfClientId) have.self = true;
      return;
    }
    byId.set(u.id, {
      id: u.id,
      name: typeof u.name === "string" && u.name ? u.name : "A teammate",
      colorIndex: typeof u.colorIndex === "number" ? u.colorIndex : 0,
      mode,
      self: u.id === selfUserId || clientId === selfClientId,
      clientIds: [clientId],
    });
  });
  return [...byId.values()].sort((a, b) => Number(b.self) - Number(a.self) || Number(b.mode === "edit") - Number(a.mode === "edit") || a.name.localeCompare(b.name));
}

/** "Just you", "2 people editing", "1 person editing" ... for the header. Viewers are not counted as editing. */
export function editingSummary(users: PresenceUser[]): string {
  const editing = users.filter((u) => u.mode === "edit").length;
  const viewing = users.length - editing;
  if (users.length <= 1) return users[0]?.mode === "view" ? "Viewing" : "Only you";
  const parts = [`${editing} ${editing === 1 ? "person" : "people"} editing`];
  if (viewing > 0) parts.push(`${viewing} viewing`);
  return parts.join(", ");
}
