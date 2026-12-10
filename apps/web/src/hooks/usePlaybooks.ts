import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { playbooksApi, playbooksErrorMessage, type ApproveBody, type PlaybookAction, type RuleBody } from "@/lib/api/playbooks-api";

const key = (ws: string | null, ...rest: unknown[]) => ["playbooks", ws, ...rest] as const;

export function useInvalidatePlaybooks() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return () => qc.invalidateQueries({ queryKey: ["playbooks", workspaceId] });
}

export function usePlaybookOverview() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "overview"), queryFn: ({ signal }) => playbooksApi.overview(signal), enabled: !!workspaceId });
}
export function usePlaybookList() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "list"), queryFn: ({ signal }) => playbooksApi.list(signal), enabled: !!workspaceId });
}
export function usePlaybook(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "one", id), queryFn: ({ signal }) => playbooksApi.get(id!, signal), enabled: !!workspaceId && !!id });
}
export function usePlaybookRuns(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "runs", id), queryFn: ({ signal }) => playbooksApi.runs(id!, signal), enabled: !!workspaceId && !!id });
}
export function usePlaybookTemplates() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "templates"), queryFn: ({ signal }) => playbooksApi.templates(signal), enabled: !!workspaceId, staleTime: 60_000 });
}
export function useTestTargets(enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "test-targets"), queryFn: ({ signal }) => playbooksApi.testTargets(signal), enabled: !!workspaceId && enabled });
}
export function usePlaybookActions(p: { status?: "waiting" | "done" | "all"; lead_id?: string | null; person_id?: string | null; deal_id?: string | null; playbook_id?: string; limit?: number }, enabled = true) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "actions", p), queryFn: ({ signal }) => playbooksApi.actions(p, signal), enabled: !!workspaceId && enabled, refetchInterval: 60_000 });
}
export function useMeetingPrompts(p: { lead_id?: string | null; person_id?: string | null }) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: key(workspaceId, "prompts", p), queryFn: ({ signal }) => playbooksApi.meetingPrompts(p, signal), enabled: !!workspaceId && !!(p.lead_id || p.person_id), staleTime: 60_000 });
}

/** A mutation that refreshes every playbook query afterwards and says what went wrong in plain words. */
function useAct<V, R>(fn: (v: V) => Promise<R>, ok?: string | ((r: R) => string | null)) {
  const invalidate = useInvalidatePlaybooks();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      const msg = typeof ok === "function" ? ok(r) : ok;
      if (msg) toast.success(msg);
      void invalidate();
    },
    onError: (e: unknown) => {
      toast.error(playbooksErrorMessage(e));
      void invalidate();
    },
  });
}

export const useCreatePlaybook = () => useAct((v: Parameters<typeof playbooksApi.create>[0]) => playbooksApi.create(v), "Playbook created as a draft");
export const useUpdatePlaybook = (id: string) => useAct((v: Parameters<typeof playbooksApi.update>[1]) => playbooksApi.update(id, v));
export const useSetStatus = (id: string) => useAct((v: { status: "on" | "off"; revision?: number }) => playbooksApi.setStatus(id, v.status, v.revision), (r) => (r.playbook.status === "on" ? "Playbook is on. It starts with what happens from now." : "Playbook is off"));
export const useDeletePlaybook = () => useAct((id: string) => playbooksApi.remove(id), "Playbook deleted");
export const useSaveRule = (id: string) => useAct((v: { ruleId?: string; body: RuleBody }) => (v.ruleId ? playbooksApi.updateRule(id, v.ruleId, v.body) : playbooksApi.addRule(id, v.body)), "Rule saved");
export const useDeleteRule = (id: string) => useAct((ruleId: string) => playbooksApi.deleteRule(id, ruleId), "Rule removed");
export const useReviewRule = (id: string) => useAct((v: { ruleId: string; decision: "accept" | "dismiss"; edits?: RuleBody }) => playbooksApi.review(id, v.ruleId, v.decision, v.edits), undefined);
export const useReorderRules = (id: string) => useAct((order: string[]) => playbooksApi.reorder(id, order));
export const useEnableTemplate = () => useAct((v: { key: string; name?: string }) => playbooksApi.enableTemplate(v.key, v.name), "Added as a draft. Review it and switch it on when you are ready.");
export const useCompile = () => useAct(() => playbooksApi.compile());
export const useUpdateSettings = () => useAct((v: Parameters<typeof playbooksApi.updateSettings>[0]) => playbooksApi.updateSettings(v), "Settings saved");
export const useDryRun = (id: string) => useMutation({ mutationFn: (target: { type: string; id: string }) => playbooksApi.test(id, target), onError: (e: unknown) => toast.error(playbooksErrorMessage(e)) });
export const useMeetingResult = () => useAct((v: { bookingId: string; result: "went_well" | "not_now" }) => playbooksApi.meetingResult(v.bookingId, v.result), "Thanks. Your playbooks will take it from here.");

const DONE: Record<string, string> = {
  create_task: "Task created", followup_message_draft: "Saved as a draft", crm_update: "CRM updated", next_meeting_proposal: "Done", create_quote_doc: "Quote document created", sop_suggestion: "Suggestion added to the document", memory_proposal: "Saved as a memory",
};
export const useApprovePlaybookAction = (opts: { onDone?: (a: PlaybookAction) => void } = {}) =>
  useAct((v: { id: string; body?: ApproveBody }) => playbooksApi.approve(v.id, v.body ?? {}), (r) => { opts.onDone?.(r.action); return r.action.already_done ? "Already done" : DONE[r.action.kind] ?? "Done"; });
export const useSkipPlaybookAction = () => useAct((id: string) => playbooksApi.skip(id));
export const useUndoPlaybookAction = () => useAct((id: string) => playbooksApi.undo(id), "Undone");
export const useRefreshPlaybookSlots = () => useAct((id: string) => playbooksApi.slots(id));
export const useApproveInternalPlaybook = () => useAct((f: { lead_id?: string; deal_id?: string; person_id?: string }) => playbooksApi.approveInternal(f), (r) => `${r.executed.length} done${r.failed.length ? `, ${r.failed.length} could not run` : ""}`);
