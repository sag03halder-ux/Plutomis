/**
 * Keyboard shortcut layer: one window listener per `useShortcuts` call, a
 * typing guard, and a static list that feeds the "?" help dialog.
 *
 * Key strings: "mod+k" (Cmd on Mac, Ctrl elsewhere), "?" for a single key, and
 * "g d" for a two key sequence (press g, then d within a second).
 */

import { useEffect, useRef } from "react";

export interface ShortcutDef {
  id: string;
  /** Keys as shown in the help dialog, in press order. "mod" renders as Cmd or Ctrl. */
  keys: string[];
  description: string;
  group: "General" | "Go to" | "Tasks" | "Messages" | "Canvas" | "Calendar" | "Inbox";
}

/** The shortcuts the app registers today. New features add their own entries here. */
export const SHORTCUTS: ShortcutDef[] = [
  { id: "command-menu", keys: ["mod", "K"], description: "Open the command menu", group: "General" },
  { id: "help", keys: ["?"], description: "Show keyboard shortcuts", group: "General" },
  { id: "toggle-sidebar", keys: ["mod", "B"], description: "Collapse or expand the sidebar", group: "General" },
  { id: "ask-agent", keys: ["mod", "J"], description: "Open or close Pluto", group: "General" },
  { id: "copilot-focus", keys: ["mod", "."], description: "Focus mode on Pluto page (hides the sidebar and top bar)", group: "General" },
  { id: "go-dashboard", keys: ["G", "D"], description: "Go to Today", group: "Go to" },
  { id: "go-campaigns", keys: ["G", "C"], description: "Go to Campaigns", group: "Go to" },
  { id: "go-leads", keys: ["G", "L"], description: "Go to Lists", group: "Go to" },
  { id: "go-inbox", keys: ["G", "I"], description: "Go to Inbox", group: "Go to" },
  { id: "go-posts", keys: ["G", "P"], description: "Go to Posts", group: "Go to" },
  { id: "go-files", keys: ["G", "F"], description: "Go to Files", group: "Go to" },
  { id: "go-tasks", keys: ["G", "T"], description: "Go to Tasks", group: "Go to" },
  { id: "task-new", keys: ["C"], description: "New task (on the Tasks page)", group: "Tasks" },
  { id: "task-next", keys: ["J"], description: "Move down the list", group: "Tasks" },
  { id: "task-prev", keys: ["K"], description: "Move up the list", group: "Tasks" },
  { id: "task-open", keys: ["Enter"], description: "Open the focused task", group: "Tasks" },
  { id: "task-select", keys: ["X"], description: "Select or deselect the task", group: "Tasks" },
  { id: "task-status", keys: ["S"], description: "Set status", group: "Tasks" },
  { id: "task-priority", keys: ["P"], description: "Set priority", group: "Tasks" },
  { id: "task-assignee", keys: ["A"], description: "Set assignee", group: "Tasks" },
  { id: "task-search", keys: ["/"], description: "Search tasks", group: "Tasks" },
  { id: "task-clear", keys: ["Esc"], description: "Clear selection and focus", group: "Tasks" },
  { id: "task-submit", keys: ["mod", "Enter"], description: "Create the task (in the New task dialog)", group: "Tasks" },
  { id: "go-messages", keys: ["G", "M"], description: "Go to Messages", group: "Go to" },
  { id: "messages-prev", keys: ["["], description: "Previous conversation", group: "Messages" },
  { id: "messages-next", keys: ["]"], description: "Next conversation", group: "Messages" },
  { id: "messages-new", keys: ["N"], description: "New direct message", group: "Messages" },
  { id: "messages-edit-last", keys: ["↑"], description: "Edit your last message (in an empty composer)", group: "Messages" },
  { id: "go-docs", keys: ["G", "O"], description: "Go to Docs", group: "Go to" },
  { id: "doc-save-version", keys: ["mod", "S"], description: "Save a version of the open doc", group: "General" },
  { id: "go-crm", keys: ["G", "R"], description: "Go to People", group: "Go to" },
  { id: "go-canvas", keys: ["G", "V"], description: "Go to Canvas", group: "Go to" },
  { id: "go-calendar", keys: ["G", "K"], description: "Go to Calendar", group: "Go to" },
  { id: "go-meeting-notes", keys: ["G", "N"], description: "Go to Meeting notes", group: "Go to" },
  { id: "go-accounts", keys: ["G", "A"], description: "Go to LinkedIn accounts", group: "Go to" },
  { id: "go-engagement", keys: ["G", "E"], description: "Go to Engagement", group: "Go to" },
  { id: "go-settings", keys: ["G", "S"], description: "Go to Settings", group: "Go to" },
  { id: "go-guides", keys: ["G", "H"], description: "Go to Guides", group: "Go to" },
  { id: "calendar-today", keys: ["T"], description: "Jump to today (on the Calendar page)", group: "Calendar" },
  { id: "calendar-prev", keys: ["←"], description: "Previous day, week or month", group: "Calendar" },
  { id: "calendar-next", keys: ["→"], description: "Next day, week or month", group: "Calendar" },
  { id: "calendar-month", keys: ["M"], description: "Month view", group: "Calendar" },
  { id: "calendar-week", keys: ["W"], description: "Week view", group: "Calendar" },
  { id: "calendar-day", keys: ["D"], description: "Day view", group: "Calendar" },
  { id: "calendar-new", keys: ["N"], description: "New meeting", group: "Calendar" },
  { id: "inbox-next", keys: ["J"], description: "Next conversation (Inbox)", group: "Inbox" },
  { id: "inbox-prev", keys: ["K"], description: "Previous conversation", group: "Inbox" },
  { id: "inbox-open", keys: ["Enter"], description: "Open the conversation", group: "Inbox" },
  { id: "inbox-reply", keys: ["R"], description: "Reply (focus the message box)", group: "Inbox" },
  { id: "inbox-archive", keys: ["E"], description: "Archive the conversation or the selection", group: "Inbox" },
  { id: "inbox-snooze", keys: ["S"], description: "Snooze until tomorrow morning", group: "Inbox" },
  { id: "inbox-unread", keys: ["U"], description: "Mark as unread", group: "Inbox" },
  { id: "inbox-assign", keys: ["A"], description: "Assign", group: "Inbox" },
  { id: "inbox-context", keys: ["I"], description: "Show or hide the details panel", group: "Inbox" },
  { id: "inbox-triage", keys: ["T"], description: "Triage mode", group: "Inbox" },
  { id: "inbox-views", keys: ["1", "6"], description: "Switch view (Needs reply to All)", group: "Inbox" },
  { id: "inbox-select", keys: ["X"], description: "Select for a bulk action", group: "Inbox" },
  { id: "inbox-search", keys: ["/"], description: "Search the inbox", group: "Inbox" },
  { id: "inbox-send", keys: ["mod", "Enter"], description: "Send, only while the cursor is in the message box", group: "Inbox" },
  { id: "canvas-select", keys: ["V"], description: "Select tool", group: "Canvas" },
  { id: "canvas-pan", keys: ["H"], description: "Pan tool (or hold Space and drag)", group: "Canvas" },
  { id: "canvas-note", keys: ["N"], description: "Add a note", group: "Canvas" },
  { id: "canvas-text", keys: ["T"], description: "Add text", group: "Canvas" },
  { id: "canvas-rect", keys: ["R"], description: "Add a shape", group: "Canvas" },
  { id: "canvas-frame", keys: ["F"], description: "Add a frame", group: "Canvas" },
  { id: "canvas-undo", keys: ["mod", "Z"], description: "Undo", group: "Canvas" },
  { id: "canvas-redo", keys: ["mod", "Shift", "Z"], description: "Redo", group: "Canvas" },
  { id: "canvas-copy", keys: ["mod", "C"], description: "Copy the selection", group: "Canvas" },
  { id: "canvas-paste", keys: ["mod", "V"], description: "Paste", group: "Canvas" },
  { id: "canvas-duplicate", keys: ["mod", "D"], description: "Duplicate the selection", group: "Canvas" },
  { id: "canvas-delete", keys: ["Del"], description: "Delete the selection", group: "Canvas" },
];

export const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

/** True when key presses belong to a text field or editor and must not trigger shortcuts. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  // Editors (Tiptap, Lexical) and ARIA text boxes.
  return !!target.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"], .ProseMirror');
}

export interface ShortcutBinding {
  keys: string;
  handler: (event: KeyboardEvent) => void;
  /** Fire even while typing. Only for chords with a modifier, such as mod+k. */
  allowInInput?: boolean;
  enabled?: boolean;
}

interface Step {
  key: string;
  mod: boolean;
}

function parse(keys: string): Step[] {
  return keys
    .trim()
    .split(/\s+/)
    .map((part) => {
      const pieces = part.split("+");
      const key = pieces[pieces.length - 1]!.toLowerCase();
      return { key, mod: pieces.slice(0, -1).includes("mod") };
    });
}

function stepMatches(step: Step, e: KeyboardEvent): boolean {
  if (e.key.toLowerCase() !== step.key) return false;
  if (step.mod) return (e.metaKey || e.ctrlKey) && !e.altKey;
  return !e.metaKey && !e.ctrlKey && !e.altKey;
}

const SEQUENCE_WINDOW_MS = 1000;

const modalOpen = () => !!document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');

export function useShortcuts(bindings: ShortcutBinding[]) {
  const ref = useRef(bindings);
  ref.current = bindings;

  useEffect(() => {
    let buffer: { key: string; at: number } | null = null;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const typing = isTypingTarget(e.target);
      const now = Date.now();
      const prev = buffer && now - buffer.at < SEQUENCE_WINDOW_MS ? buffer.key : null;
      buffer = null;
      let startsSequence = false;

      for (const b of ref.current) {
        if (b.enabled === false) continue;
        const steps = parse(b.keys);
        if (typing && !b.allowInInput) continue;
        // Plain keys stay quiet behind a dialog; chords with a modifier still work.
        if (!steps[0]!.mod && modalOpen()) continue;

        if (steps.length === 1) {
          if (stepMatches(steps[0]!, e)) {
            e.preventDefault();
            b.handler(e);
            return;
          }
        } else if (steps.length === 2) {
          if (prev === steps[0]!.key && stepMatches(steps[1]!, e)) {
            e.preventDefault();
            b.handler(e);
            return;
          }
          if (stepMatches(steps[0]!, e)) startsSequence = true;
        }
      }

      if (startsSequence) buffer = { key: e.key.toLowerCase(), at: now };
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
