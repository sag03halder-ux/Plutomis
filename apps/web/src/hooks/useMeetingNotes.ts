import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { meetingNotesApi, meetingNotesErrorMessage, type ApproveBody, type ListParams, type NoteAction, type NoteActionsResponse, type NoteDetail, type NoteListItem, type RecordActions } from "@/lib/api/meeting-notes-api";
import { queryKeys } from "@/lib/query";

/** While a note is being processed the list and the note refresh every few seconds, then stop. */
const ACTIVE: NoteListItem["state"][] = ["recording", "processing"];
const isBusy = (n: NoteListItem) => ACTIVE.includes(n.state) || n.summary_state === "pending";
export const POLL_MS = 4000;

export function useMeetingNotesList(params: ListParams, opts: { enabled?: boolean } = {}) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.meetingNotes.list(workspaceId, params),
    queryFn: ({ signal }) => meetingNotesApi.list(params, signal),
    enabled: !!workspaceId && (opts.enabled ?? true),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.notes.some(isBusy) ? POLL_MS : false),
  });
}

export function useMeetingNote(id: string | undefined) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.meetingNotes.detail(workspaceId, id),
    queryFn: ({ signal }) => meetingNotesApi.get(id!, signal),
    enabled: !!workspaceId && !!id,
    retry: (count, err: any) => err?.status !== 404 && count < 2,
    refetchInterval: (q) => (q.state.data && isBusy(q.state.data.note) ? POLL_MS : false),
  });
}

export function useMeetingNotesSettings() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.meetingNotes.settings(workspaceId), queryFn: () => meetingNotesApi.settings(), enabled: !!workspaceId });
}

/** The signed-in person's Google Calendar status for automatic recording (one cached Google call at most per minute on the server). */
export function useMeetingNotesCalendarStatus(enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.meetingNotes.calendarStatus(workspaceId), queryFn: () => meetingNotesApi.calendarStatus(), enabled: !!workspaceId && enabled, staleTime: 60_000 });
}

export function useMeetingNoteDevices() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.meetingNotes.devices(workspaceId), queryFn: () => meetingNotesApi.devices(), enabled: !!workspaceId });
}

export function useInvalidateMeetingNotes() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return () => qc.invalidateQueries({ queryKey: queryKeys.meetingNotes.all(workspaceId) });
}

function useNoteMutation<V, R>(fn: (v: V) => Promise<R>, success?: string, onDone?: (r: R) => void) {
  const invalidate = useInvalidateMeetingNotes();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      if (success) toast.success(success);
      void invalidate();
      onDone?.(r);
    },
    onError: (e: unknown) => toast.error(meetingNotesErrorMessage(e)),
  });
}

export const useRetryNote = () => useNoteMutation((id: string) => meetingNotesApi.retry(id), "Trying again");
export const useRegenerateSummary = () => useNoteMutation((id: string) => meetingNotesApi.regenerate(id), "Writing a new summary");
export const useDeleteNote = (onDone?: () => void) => useNoteMutation((id: string) => meetingNotesApi.remove(id), "Note deleted", onDone);
export const usePatchNote = (onDone?: (n: NoteListItem) => void) =>
  useNoteMutation((v: { id: string; body: { title?: string | null; booking_id?: string | null; lead_id?: string | null } }) => meetingNotesApi.patch(v.id, v.body), "Saved", (r) => onDone?.(r.note));
export const useSaveSettings = () => useNoteMutation((body: Parameters<typeof meetingNotesApi.putSettings>[0]) => meetingNotesApi.putSettings(body), "Settings saved");
export const useRevokeDevice = () => useNoteMutation((id: string) => meetingNotesApi.revokeDevice(id), "Browser disconnected");

// ---------------------------------------------------------------------------------------------------- next actions (migration 65)

/** The proposals of one note. They are prepared in the background after the summary, so the list refreshes by itself until they are ready. */
export function useNoteActions(noteId: string | undefined, opts: { enabled?: boolean } = {}) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.meetingNotes.actions(workspaceId, noteId),
    queryFn: ({ signal }) => meetingNotesApi.actions(noteId!, signal),
    enabled: !!workspaceId && !!noteId && (opts.enabled ?? true),
    retry: (count, err: any) => err?.status !== 404 && count < 2,
    refetchInterval: (q) => (q.state.data?.state === "pending" ? POLL_MS : false),
  });
}

/** What still waits for a decision on a lead, a person or a deal (the compact list). */
export function useRecordActions(scope: { lead_id?: string | null; person_id?: string | null; deal_id?: string | null }, opts: { enabled?: boolean } = {}) {
  const { workspaceId } = useWorkspace();
  const clean = scope.deal_id ? { deal_id: scope.deal_id } : scope.person_id ? { person_id: scope.person_id } : scope.lead_id ? { lead_id: scope.lead_id } : null;
  return useQuery<RecordActions>({
    queryKey: queryKeys.meetingNotes.recordActions(workspaceId, clean),
    queryFn: ({ signal }) => meetingNotesApi.actionsFor(clean!, signal),
    enabled: !!workspaceId && !!clean && (opts.enabled ?? true),
  });
}

/** After an action ran, what it touched (tasks, the CRM, documents, the calendar, memories, the Bot) is stale as well. */
function useInvalidateAfterAction() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => ["meeting-notes", "tasks", "crm", "docs", "booking", "calendar", "memory", "bot", "email-inbox", "search"].includes(String(q.queryKey[0])) });
}

const ACTION_DONE: Record<string, string> = {
  task: "Task created",
  followup_message: "Draft saved",
  quotation: "Quote document created",
  next_meeting: "Done",
  crm_update: "CRM updated",
  sop_update: "Suggestion added to the document",
  knowledge_item: "Added to the bot's knowledge as a draft",
  memory: "Saved as a memory",
};

export function useApproveAction(noteId: string, opts: { onDone?: (a: NoteAction) => void } = {}) {
  const invalidate = useInvalidateAfterAction();
  return useMutation({
    mutationFn: (v: { id: string; body?: ApproveBody }) => meetingNotesApi.approveAction(noteId, v.id, v.body ?? {}),
    onSuccess: (r) => {
      toast.success(r.action.already_done ? "Already done" : ACTION_DONE[r.action.kind] ?? "Done");
      void invalidate();
      opts.onDone?.(r.action);
    },
    onError: (e: unknown) => {
      toast.error(meetingNotesErrorMessage(e));
      void invalidate();
    },
  });
}

export function useSkipAction(noteId: string) {
  const invalidate = useInvalidateAfterAction();
  return useMutation({ mutationFn: (id: string) => meetingNotesApi.skipAction(noteId, id), onSuccess: () => void invalidate(), onError: (e: unknown) => toast.error(meetingNotesErrorMessage(e)) });
}

export function useUndoAction(noteId: string) {
  const invalidate = useInvalidateAfterAction();
  return useMutation({
    mutationFn: (id: string) => meetingNotesApi.undoAction(noteId, id),
    onSuccess: () => {
      toast.success("Undone");
      void invalidate();
    },
    onError: (e: unknown) => toast.error(meetingNotesErrorMessage(e)),
  });
}

export function useRefreshSlots(noteId: string) {
  const invalidate = useInvalidateAfterAction();
  return useMutation({ mutationFn: (id: string) => meetingNotesApi.refreshSlots(noteId, id), onSuccess: () => void invalidate(), onError: (e: unknown) => toast.error(meetingNotesErrorMessage(e)) });
}

export function useApproveInternal(noteId: string) {
  const invalidate = useInvalidateAfterAction();
  return useMutation({
    mutationFn: () => meetingNotesApi.approveInternal(noteId),
    onSuccess: (r) => {
      toast.success(r.executed.length ? `${r.executed.length} ${r.executed.length === 1 ? "action" : "actions"} done` : "Nothing to approve here");
      if (r.failed.length) toast.error(`${r.failed.length} could not be done: ${r.failed[0].error}`);
      void invalidate();
    },
    onError: (e: unknown) => toast.error(meetingNotesErrorMessage(e)),
  });
}

export function useGenerateActions(noteId: string) {
  const invalidate = useInvalidateAfterAction();
  return useMutation({
    mutationFn: () => meetingNotesApi.generateActions(noteId),
    onSuccess: () => {
      toast.success("Preparing the next actions");
      void invalidate();
    },
    onError: (e: unknown) => toast.error(meetingNotesErrorMessage(e)),
  });
}

export type { NoteActionsResponse };
export type { NoteDetail, NoteListItem };
