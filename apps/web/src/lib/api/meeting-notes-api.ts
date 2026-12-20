/**
 * Meeting notes API client: /api/v1/meeting-notes/* (api-server routes/meeting-notes). Cookies and the x-workspace-id header come from apiJson.
 * Errors carry `error.code`: booking_required, consent_required, outside_booking_window, minutes_cap_reached (402, with used_minutes and cap_minutes in
 * the body), not_failed, audio_gone, not_ready ...
 */
import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import { ApiError, apiJson } from "./http";

const M = "/api/v1/meeting-notes";

export type NoteState = "recording" | "processing" | "ready" | "failed";
export type SummaryState = "none" | "pending" | "ready" | "failed";
export type SuggestedOutcome = "held" | "no_show" | "unknown";
export type Channel = "you" | "them" | "mix";

export interface NoteListItem {
  id: string;
  title: string;
  custom_title: string | null;
  state: NoteState;
  step: string | null;
  progress: { done: number; total: number };
  summary_state: SummaryState;
  /** The next actions waiting for a decision (migration 65). */
  actions?: { state: ActionsState; proposed: number };
  source: "extension" | "upload";
  platform: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number;
  language: string | null;
  has_channels: boolean;
  created_by: string;
  lead: { id: string; name: string | null } | null;
  booking: { id: string; attendee_name: string | null; starts_at: string | null; outcome: string; status: string | null } | null;
  person_id: string | null;
  link_source: "none" | "auto" | "manual";
  suggested_outcome: SuggestedOutcome | null;
  excerpt: string | null;
  error: { code: string; message: string } | null;
  audio_deleted: boolean;
  can_retry: boolean;
  created_at: string | null;
}

export interface ActionItem { text: string; owner: "you" | "them" | "unknown"; due_hint?: string | null }

/** The meeting brief (migration 65): every item carries the moments of the call it rests on, in milliseconds. */
export interface BriefItem { text: string; evidence_ms: number[] }
export interface BriefCommitment extends BriefItem { due: string | null; due_text: string | null }
export interface SuggestedAnswer { text: string; source: { type: string; id: string; title: string }; internal: boolean }
export type CareKey = "needs" | "pain" | "budget" | "timeline" | "decision_makers" | "competitors";
export const CARE_LABEL: Record<CareKey, string> = { needs: "Needs", pain: "Pain points", budget: "Budget", timeline: "Timeline", decision_makers: "Decision makers", competitors: "Competitors" };
export interface Brief {
  takeaways: BriefItem[];
  cares: Record<CareKey, BriefItem[]>;
  objections: (BriefItem & { response: string | null; suggested_answer: SuggestedAnswer | null })[];
  commitments: { ours: BriefCommitment[]; theirs: BriefCommitment[] };
  risks: BriefItem[];
  next_steps: BriefItem[];
  questions: BriefItem[];
  action_items: (BriefItem & { owner: "you" | "them" | "unknown"; due_hint: string | null })[];
}
export type ActionsState = "none" | "pending" | "ready" | "failed";
export interface Objection { text: string; response?: string | null }
export interface NoteSummary {
  title: string | null;
  summary: string;
  /** Null for notes summarized before the brief existed: the older fields below are then shown. */
  brief: Brief | null;
  action_items: ActionItem[];
  objections: Objection[];
  questions: string[];
  next_steps: string[];
  suggested_outcome: SuggestedOutcome;
  outcome_reason: string | null;
  model: string | null;
  generated_at: string | null;
}
export interface Segment { seq: number; start_ms: number; end_ms: number; channel: Channel; text: string }
export interface NoteDetail { note: NoteListItem; summary: NoteSummary | null; transcript: Segment[] }

export interface Disclosure { version: string; title: string; points: string[]; accept_label: string }
export interface UsageSummary { period: string; used_minutes: number; cap_minutes: number; retention_days: number | null }
export type ActionKind = "task" | "followup_message" | "quotation" | "next_meeting" | "crm_update" | "sop_update" | "knowledge_item" | "memory";
export type ActionMode = "off" | "suggest" | "auto";
export type ActionSettings = Record<ActionKind, ActionMode>;
/** Can Plutomis read this person's Google Calendar for automatic recording? */
export type CalendarStatus = "ok" | "not_connected" | "needs_reconnect" | "no_event_access" | "unavailable";
export interface Settings { monthly_minutes_cap: number; retention_days: number | null; allow_other_recordings: boolean; allow_auto_record: boolean; actions: ActionSettings }
export interface SettingsResponse {
  settings: Settings;
  usage: UsageSummary;
  consent_notice: string;
  disclosure: Disclosure;
  /** The transcription service(s) this installation sends audio to, in words, for example "Groq, or OpenAI as a fallback". */
  audio_service?: string;
  consent: { version: string; accepted: boolean };
  max_upload_mb: number;
  can_manage: boolean;
}
export type ActionStatus = "proposed" | "approved" | "executed" | "skipped" | "failed";
export interface ActionFlag { code: string; severity: "check" | "info"; message: string; items?: string[]; at?: number[] }
export interface NoteAction {
  id: string;
  note_id: string;
  kind: ActionKind;
  label: string;
  status: ActionStatus;
  title: string;
  /** What will be done (or was done, under `result`). Filled in by the server from records; the text fields are editable on approval. */
  payload: Record<string, any>;
  evidence: { ms: number }[];
  flags: ActionFlag[];
  confidence: number | null;
  edited: boolean;
  lead_id: string | null;
  person_id: string | null;
  deal_id: string | null;
  decided_by: string | null;
  decided_at: string | null;
  executed_at: string | null;
  executed_ref: { type: string; id: string } | null;
  ledger_action_id: string | null;
  undoable: boolean;
  undone: boolean;
  error: string | null;
  created_at: string | null;
  already_done?: boolean;
}
export interface NoteActionsResponse { state: ActionsState; generated_at: string | null; can_regenerate: boolean; settings: ActionSettings; actions: NoteAction[] }
export interface RecordActions { pending: number; actions: (NoteAction & { note_title: string | null })[] }
export interface ApproveBody { edits?: Record<string, unknown>; confirm_flags?: boolean }

export interface Device { id: string; user_id: string; label: string; token_prefix: string; created_at: string | null; last_seen_at: string | null; revoked_at: string | null }

export interface ListParams { q?: string; lead_id?: string; person_id?: string; deal_id?: string; booking_id?: string; state?: NoteState; from?: string; to?: string; mine?: boolean; deep?: boolean; limit?: number; cursor?: string }

const qs = (p: Record<string, string | number | boolean | undefined | null>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
};

export const meetingNotesApi = {
  list: (p: ListParams = {}, signal?: AbortSignal) =>
    apiJson<{ notes: NoteListItem[]; next_cursor: string | null }>(`${M}/notes${qs({ ...p, mine: p.mine ? "true" : undefined, deep: p.deep ? "true" : undefined })}`, { signal }),
  get: (id: string, signal?: AbortSignal) => apiJson<NoteDetail>(`${M}/notes/${encodeURIComponent(id)}`, { signal }),
  patch: (id: string, body: { title?: string | null; booking_id?: string | null; lead_id?: string | null }) => apiJson<{ note: NoteListItem }>(`${M}/notes/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  remove: (id: string) => apiJson<{ success: true }>(`${M}/notes/${encodeURIComponent(id)}`, { method: "DELETE" }),
  retry: (id: string) => apiJson<{ note: NoteListItem }>(`${M}/notes/${encodeURIComponent(id)}/retry`, { method: "POST", body: {} }),
  regenerate: (id: string) => apiJson<{ note: NoteListItem }>(`${M}/notes/${encodeURIComponent(id)}/summary/regenerate`, { method: "POST", body: {} }),
  settings: () => apiJson<SettingsResponse>(`${M}/settings`),
  calendarStatus: () => apiJson<{ calendar_status: CalendarStatus }>(`${M}/calendar-status`),
  actions: (id: string, signal?: AbortSignal) => apiJson<NoteActionsResponse>(`${M}/notes/${encodeURIComponent(id)}/actions`, { signal }),
  generateActions: (id: string) => apiJson<NoteActionsResponse>(`${M}/notes/${encodeURIComponent(id)}/actions/generate`, { method: "POST", body: {} }),
  approveAction: (id: string, actionId: string, body: ApproveBody = {}) => apiJson<{ action: NoteAction }>(`${M}/notes/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/approve`, { method: "POST", body }),
  skipAction: (id: string, actionId: string) => apiJson<{ action: NoteAction }>(`${M}/notes/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/skip`, { method: "POST", body: {} }),
  undoAction: (id: string, actionId: string) => apiJson<{ action: NoteAction }>(`${M}/notes/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/undo`, { method: "POST", body: {} }),
  refreshSlots: (id: string, actionId: string) => apiJson<{ action: NoteAction }>(`${M}/notes/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/slots`, { method: "POST", body: {} }),
  approveInternal: (id: string) => apiJson<{ executed: string[]; failed: { id: string; error: string }[]; skipped_not_internal: number } & NoteActionsResponse>(`${M}/notes/${encodeURIComponent(id)}/actions/approve-internal`, { method: "POST", body: {} }),
  actionsFor: (scope: { lead_id?: string; person_id?: string; deal_id?: string }, signal?: AbortSignal) => apiJson<RecordActions>(`${M}/actions${qs(scope)}`, { signal }),
  docTargets: (q: string, signal?: AbortSignal) => apiJson<{ docs: { id: string; title: string }[] }>(`${M}/doc-targets${qs({ q })}`, { signal }),
  putSettings: (body: Partial<Omit<Settings, "actions">> & { actions?: Partial<ActionSettings> }) => apiJson<{ settings: Settings; usage: UsageSummary }>(`${M}/settings`, { method: "PUT", body }),
  acceptConsent: (version: string) => apiJson<{ consent: { version: string; accepted: boolean } }>(`${M}/consent`, { method: "POST", body: { version } }),
  startPairing: () => apiJson<{ code: string; expires_at: string; ttl_seconds: number }>(`${M}/pairing/start`, { method: "POST", body: {} }),
  devices: () => apiJson<{ devices: Device[] }>(`${M}/devices`),
  revokeDevice: (id: string) => apiJson<{ success: true }>(`${M}/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** Uploads one recording (XMLHttpRequest, to report progress). Resolves with the new note id; rejects with an ApiError carrying the server's code. */
export function uploadRecording(
  file: File,
  opts: { bookingId?: string | null; otherRecording?: boolean; title?: string; startedAt?: string; onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<{ id: string; state: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}${M}/notes/upload${qs({ booking_id: opts.bookingId ?? undefined, other: opts.otherRecording ? "true" : undefined, title: opts.title, started_at: opts.startedAt })}`);
    xhr.withCredentials = true;
    for (const [k, v] of Object.entries(getAuthHeader())) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && opts.onProgress?.(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError("Network error. Check your connection and try again.", 0));
    xhr.onabort = () => reject(new ApiError("Upload cancelled", 0));
    xhr.onload = () => {
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.id) {
        opts.onProgress?.(1);
        resolve({ id: body.id, state: body.state });
        return;
      }
      const raw = body?.error;
      reject(new ApiError((typeof raw === "string" ? raw : raw?.message) || `Upload failed (${xhr.status})`, xhr.status, typeof raw?.code === "string" ? raw.code : null, body));
    };
    opts.signal?.addEventListener("abort", () => xhr.abort());
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

export const STATE_LABEL: Record<NoteState, string> = { recording: "Recording", processing: "Processing", ready: "Ready", failed: "Failed" };
export const STEP_LABEL: Record<string, string> = { queued: "Waiting in line", transcribing: "Transcribing", merging: "Putting the transcript together", summarizing: "Writing the summary" };

/** The failure codes of a note in plain words. */
export function noteErrorText(code: string | null | undefined, fallback?: string): string {
  const map: Record<string, string> = {
    no_provider: "Transcription is not set up on this server.",
    audio_missing: "The audio of this recording was not found.",
    too_large: "This file is too large to transcribe on this server.",
    no_speech: "No speech was found in this recording.",
    processing_failed: "Processing failed.",
    groq_429: "The transcription service was busy.",
    groq_500: "The transcription service had a problem.",
  };
  return (code && map[code]) || fallback || "Something went wrong while processing this recording.";
}

export function meetingNotesErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const map: Record<string, string> = {
      booking_required: "Choose the booked meeting this recording belongs to.",
      consent_required: "Read and accept the recording notice first.",
      unsupported_audio: "That file is not a webm, mp3, m4a, mp4 or wav recording.",
      file_too_large: e.message,
      audio_gone: "The audio of this recording was deleted after 24 hours. Upload it again.",
      other_recordings_off: "Uploading recordings that are not tied to a booking is switched off for this workspace.",
      flags_unconfirmed: "Check the highlighted items first, then confirm.",
      email_not_confirmed: "The attendee's email address is not confirmed, so a meeting cannot be booked. Create a booking link instead.",
      slot_required: "Pick one of the offered times first.",
      slot_taken: "That time is not free any more. Find other times and pick again.",
      no_email_account: "Connect an email account first (Settings, Email) to save this as a draft.",
      recipient_blocked: "This person is on a do-not-contact list, so no draft was made.",
      no_channel: "There is no email or LinkedIn conversation to put this in. Copy the text instead.",
      doc_required: "Choose the document first.",
      too_soon: "Give it a moment, then try again.",
      generation_limit: "The next actions of this note were generated as often as allowed.",
      kind_off: "This kind of action is switched off in Settings.",
      in_progress: "This is already being handled.",
    };
    if (e.code && map[e.code]) return map[e.code];
    return e.message;
  }
  return e instanceof Error ? e.message : "Something went wrong.";
}
