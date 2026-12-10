import { PATH_STEPS, type PathStepDef } from "@/content/guides/path";
import type { PathStepId } from "@/content/guides/types";

/**
 * What the app knows about the workspace, for the Getting started path. Every part is `null` when it could not be read (a failed or
 * pending request). The path never turns an unknown into "not done": a step it cannot judge shows no status.
 */
export interface PathSignals {
  linkedin: { total: number; active: number } | null;
  email: { total: number; active: number } | null;
  lists: { lists: number; people: number } | null;
  /** Messages saved in the Message library. */
  messages: { count: number } | null;
  /** `withSequence`: campaigns with a written connection note or follow-up message. `started`: campaigns that are or were running. */
  campaigns: { total: number; withSequence: number; started: number } | null;
}

export const EMPTY_SIGNALS: PathSignals = { linkedin: null, email: null, lists: null, messages: null, campaigns: null };

/** done: finished. next: the one to do now. todo: not yet. attention: started but needs you. none: no reliable signal. */
export type PathStatus = "done" | "next" | "todo" | "attention" | "none";

export interface PathStepState extends PathStepDef {
  index: number;
  status: PathStatus;
  /** A plain sentence about what was found, or null when there is nothing to add. */
  detail: string | null;
  /** True when the person ticked it themselves (steps with no signal). */
  marked: boolean;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Campaign statuses that mean the campaign has been started at some point. */
export const STARTED_STATUSES = ["active", "running", "paused", "completed"];

interface Raw {
  status: PathStatus;
  detail: string | null;
}

function judge(id: PathStepId, s: PathSignals): Raw {
  switch (id) {
    case "linkedin": {
      const a = s.linkedin;
      if (!a) return { status: "none", detail: null };
      if (a.active > 0) return { status: "done", detail: `${plural(a.active, "account", "accounts")} connected.` };
      if (a.total > 0) return { status: "attention", detail: "An account is connected but needs you to sign in again." };
      return { status: "todo", detail: null };
    }
    case "email": {
      const e = s.email;
      if (!e) return { status: "none", detail: null };
      if (e.active > 0) return { status: "done", detail: `${plural(e.active, "mailbox", "mailboxes")} connected.` };
      if (e.total > 0) return { status: "attention", detail: "A mailbox is connected but is not active." };
      return { status: "todo", detail: null };
    }
    case "list": {
      const l = s.lists;
      if (!l) return { status: "none", detail: null };
      if (l.people > 0) return { status: "done", detail: `${plural(l.people, "person", "people")} in ${plural(l.lists, "list", "lists")}.` };
      if (l.lists > 0) return { status: "todo", detail: "You have a list, but it has nobody in it yet." };
      return { status: "todo", detail: null };
    }
    case "sequence": {
      const c = s.campaigns;
      const m = s.messages;
      if (!c && !m) return { status: "none", detail: null };
      if (c && c.withSequence > 0) return { status: "done", detail: "A campaign has a message written." };
      if (m && m.count > 0) return { status: "done", detail: `${plural(m.count, "message", "messages")} in your Message library.` };
      // one of the two sources could not be read: a "no" from the other is not enough to say "not yet"
      if (!c || !m) return { status: "none", detail: null };
      return { status: "todo", detail: null };
    }
    case "campaign": {
      const c = s.campaigns;
      if (!c) return { status: "none", detail: null };
      if (c.total > 0) return { status: "done", detail: `${plural(c.total, "campaign", "campaigns")} created.` };
      return { status: "todo", detail: null };
    }
    case "start": {
      const c = s.campaigns;
      if (!c) return { status: "none", detail: null };
      if (c.started > 0) return { status: "done", detail: `${plural(c.started, "campaign has", "campaigns have")} been started.` };
      if (c.total > 0) return { status: "todo", detail: "You have a draft. It sends nothing until you start it." };
      return { status: "todo", detail: null };
    }
    case "reply":
      return { status: "none", detail: null };
  }
}

/**
 * Works out each step's state. `marked` holds the steps the person ticked themselves; it only counts for steps that have no signal
 * (a signal always wins over a tick). "Next" is the first required step that is not done, so an optional step (email) is never next.
 */
export function derivePath(signals: PathSignals, marked: readonly string[] = [], steps: PathStepDef[] = PATH_STEPS): PathStepState[] {
  const rows: PathStepState[] = steps.map((def, index) => {
    const raw = judge(def.id, signals);
    const tick = def.manual && marked.includes(def.id);
    if (raw.status === "none" && tick) return { ...def, index, status: "done", detail: "Marked as done by you.", marked: true };
    return { ...def, index, status: raw.status, detail: raw.detail, marked: false };
  });
  const nextIndex = rows.findIndex((r) => !r.optional && (r.status === "todo" || r.status === "attention"));
  if (nextIndex >= 0) {
    const r = rows[nextIndex]!;
    rows[nextIndex] = { ...r, status: r.status === "attention" ? "attention" : "next" };
  }
  return rows;
}

export interface PathSummary {
  done: number;
  /** Steps that have a status at all (done, next, todo, attention). */
  known: number;
  total: number;
  /** True when no step could be judged, so the progress line should not be shown. */
  unknown: boolean;
}

export function summarizePath(rows: PathStepState[]): PathSummary {
  const required = rows.filter((r) => !r.optional);
  return {
    done: required.filter((r) => r.status === "done").length,
    known: required.filter((r) => r.status !== "none").length,
    total: required.length,
    unknown: required.every((r) => r.status === "none"),
  };
}

/** Reads a campaign list row (as the API returns it) into the counts the path needs. */
export function campaignFacts(rows: unknown): PathSignals["campaigns"] {
  if (!Array.isArray(rows)) return null;
  let withSequence = 0;
  let started = 0;
  for (const r of rows as Record<string, unknown>[]) {
    if (STARTED_STATUSES.includes(String(r?.status ?? ""))) started += 1;
    if (hasMessage(r?.follow_up_messages ?? r?.followUpMessages) || String(r?.message_template ?? "").trim()) withSequence += 1;
  }
  return { total: rows.length, withSequence, started };
}

function hasMessage(raw: unknown): boolean {
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return false; }
  }
  return Array.isArray(v) && v.some((m) => String((m as { message?: unknown; text?: unknown })?.message ?? (m as { text?: unknown })?.text ?? "").trim().length > 0);
}
