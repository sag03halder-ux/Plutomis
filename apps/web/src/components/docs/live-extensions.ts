/**
 * The collaboration extensions of a live doc, in a chunk of their own: the autosave editor never downloads them (nor y-tiptap,
 * yjs and y-protocols behind them). DocEditor imports this file only when it is given a live binding.
 */
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import type { AnyExtension } from "@tiptap/core";
import type { LiveBinding } from "./extensions";

/** The remote caret: a thin bar with the person's name above it, coloured from a presence token (doc-editor.css). */
function renderCaret(user: Record<string, any>): HTMLElement {
  const slot = Number.isInteger(user.colorIndex) ? String(user.colorIndex) : "0";
  const caret = document.createElement("span");
  caret.className = "doc-caret";
  caret.setAttribute("data-presence", slot);
  const label = document.createElement("span");
  label.className = "doc-caret-label";
  label.textContent = typeof user.name === "string" && user.name ? user.name : "A teammate";
  caret.appendChild(label);
  return caret;
}

function renderSelection(user: Record<string, any>) {
  const slot = Number.isInteger(user.colorIndex) ? String(user.colorIndex) : "0";
  return { nodeName: "span", class: "doc-selection", "data-presence": slot };
}

export function buildLiveExtensions(live: LiveBinding): AnyExtension[] {
  return [
    Collaboration.configure({ document: live.ydoc, field: "default" }),
    CollaborationCaret.configure({ provider: live.provider, user: live.user, render: renderCaret, selectionRender: renderSelection }),
  ];
}
