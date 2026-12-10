/** Data hooks of Plutomis Recruit (TanStack Query). Every write shows a toast; nothing here sends a message to anyone. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useMemberNames } from "./agency/agency-hooks";
import { recruitApi, type CandidateList, type FitTier, type JobInput, type JobStatus, type RejectionReason, type SearchApi, type SearchCriteria, type SearchPerson, type Stage } from "@/lib/api/recruit-api";

export const recruitKeys = {
  all: (ws: string | null) => ["recruit", ws] as const,
  jobs: (ws: string | null, status?: JobStatus) => ["recruit", ws, "jobs", status ?? "all"] as const,
  job: (ws: string | null, id: string) => ["recruit", ws, "job", id] as const,
  candidates: (ws: string | null, jobId: string, f: object) => ["recruit", ws, "candidates", jobId, f] as const,
  candidatesOf: (ws: string | null, jobId: string) => ["recruit", ws, "candidates", jobId] as const,
  candidate: (ws: string | null, id: string) => ["recruit", ws, "candidate", id] as const,
  accounts: (ws: string | null, budget: boolean) => ["recruit", ws, "accounts", budget] as const,
};

const fail = (what: string) => (e: Error) => toast.error(what, { description: e.message });

export function useRecruitJobs(status?: JobStatus) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: recruitKeys.jobs(workspaceId, status), queryFn: ({ signal }) => recruitApi.jobs(status, signal), enabled: !!workspaceId, retry: false });
}

export function useRecruitJob(id: string | undefined) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: recruitKeys.job(workspaceId, id ?? ""), queryFn: ({ signal }) => recruitApi.job(id!, signal), enabled: !!workspaceId && !!id, retry: false });
}

export function useRecruitAccounts(budget = false) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: recruitKeys.accounts(workspaceId, budget), queryFn: ({ signal }) => recruitApi.accounts(budget, signal), enabled: !!workspaceId, staleTime: 60_000, retry: false });
}

export type CandidateFilters = { stage?: Stage; q?: string; tier?: FitTier; tag?: string; sort?: "fit" | "newest" | "name" };

export function useCandidates(jobId: string | undefined, f: CandidateFilters, limit = 200) {
  const { workspaceId } = useWorkspace();
  return useQuery<CandidateList>({
    queryKey: recruitKeys.candidates(workspaceId, jobId ?? "", { ...f, limit }),
    queryFn: ({ signal }) => recruitApi.candidates(jobId!, { ...f, limit }, signal),
    enabled: !!workspaceId && !!jobId,
    placeholderData: (prev) => prev,
    retry: false,
  });
}

export function useCandidate(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: recruitKeys.candidate(workspaceId, id ?? ""), queryFn: ({ signal }) => recruitApi.candidate(id!, signal), enabled: !!workspaceId && !!id, retry: false });
}

/** Everything a pipeline change can move: the job's counts, its lists of candidates and the open candidate. */
function useRefreshJob() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return (jobId?: string | null) => {
    void qc.invalidateQueries({ queryKey: ["recruit", workspaceId, "jobs"] });
    if (jobId) {
      void qc.invalidateQueries({ queryKey: recruitKeys.job(workspaceId, jobId) });
      void qc.invalidateQueries({ queryKey: recruitKeys.candidatesOf(workspaceId, jobId) });
    }
    void qc.invalidateQueries({ queryKey: ["recruit", workspaceId, "candidate"] });
  };
}

export function useCreateJob() {
  const refresh = useRefreshJob();
  return useMutation({
    mutationFn: (body: JobInput) => recruitApi.createJob(body),
    onSuccess: (job) => { refresh(job.id); toast.success(`${job.title} is ready`, { description: "Next: find candidates. Nothing is posted or sent until you say so." }); },
    onError: fail("Could not create the job"),
  });
}

export function useUpdateJob(id: string) {
  const refresh = useRefreshJob();
  return useMutation({
    mutationFn: ({ body }: { body: JobInput; success?: string }) => recruitApi.updateJob(id, body),
    onSuccess: (_job, v) => { refresh(id); toast.success(v.success ?? "Job saved"); },
    onError: fail("Could not save the job"),
  });
}

export function useDeleteJob() {
  const refresh = useRefreshJob();
  return useMutation({
    mutationFn: (id: string) => recruitApi.deleteJob(id),
    onSuccess: () => { refresh(); toast.success("Job deleted", { description: "Its list and leads stay in Lists, with any campaign history." }); },
    onError: fail("Could not delete the job"),
  });
}

export function usePatchCandidate(jobId: string) {
  const refresh = useRefreshJob();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: { stage?: Stage; rejection_reason?: RejectionReason | null; tags?: string[] }; success?: string }) => recruitApi.patchCandidate(id, body),
    onSuccess: (_c, v) => { refresh(jobId); if (v.success) toast.success(v.success); },
    onError: fail("Could not update the candidate"),
  });
}

export function useBulkCandidates(jobId: string) {
  const refresh = useRefreshJob();
  return useMutation({
    mutationFn: (body: Parameters<typeof recruitApi.bulk>[1]) => recruitApi.bulk(jobId, body),
    onSuccess: (r, body) => { refresh(jobId); toast.success(body.remove ? `${r.changed} removed from this job` : `${r.changed} updated`); },
    onError: fail("Could not update the candidates"),
  });
}

export function useSearchCandidates(jobId: string) {
  return useMutation({
    mutationFn: (body: { criteria: SearchCriteria; api?: SearchApi; cursor?: string | null }) => recruitApi.search(jobId, body),
    onError: fail("The search did not run"),
  });
}

export function useAddCandidates(jobId: string) {
  const refresh = useRefreshJob();
  const { nameOf } = useMemberNames();
  return useMutation({
    mutationFn: ({ people, api }: { people: SearchPerson[]; api: SearchApi }) => recruitApi.addCandidates(jobId, people.map((p) => ({ ...p, source_api: api }))),
    onSuccess: (r) => {
      refresh(jobId);
      toast.success(r.added === 1 ? "1 candidate added to the pipeline" : `${r.added} candidates added to the pipeline`, {
        description: [r.already_in_job ? `${r.already_in_job} already in this job.` : "", "Nobody is contacted until you start a sequence."].filter(Boolean).join(" "),
      });
      // agency mode: people a colleague already owns in the talent pool (a warning; they were added)
      const others = r.owned_by_others ?? [];
      if (others.length) {
        toast.warning(others.length === 1 ? "1 person belongs to a colleague" : `${others.length} people belong to colleagues`, {
          description: `${others.slice(0, 4).map((o) => `${o.name ?? "Someone"} (${nameOf(o.owner_id)})`).join(", ")}${others.length > 4 ? " and more" : ""}. Check with them before reaching out.`,
          duration: 10_000,
        });
      }
    },
    onError: fail("Could not add these people"),
  });
}

export function useCandidateActions(jobId: string) {
  const refresh = useRefreshJob();
  const note = useMutation({ mutationFn: ({ id, body }: { id: string; body: string }) => recruitApi.addNote(id, body), onSuccess: () => refresh(jobId), onError: fail("Could not save the note") });
  const dropNote = useMutation({ mutationFn: ({ id, noteId }: { id: string; noteId: string }) => recruitApi.deleteNote(id, noteId), onSuccess: () => refresh(jobId), onError: fail("Could not delete the note") });
  const refreshProfile = useMutation({
    mutationFn: (id: string) => recruitApi.refreshCandidate(id),
    onSuccess: () => { refresh(jobId); toast.success("Profile refreshed", { description: "The fit was worked out again from the full profile." }); },
    onError: fail("Could not refresh the profile"),
  });
  const explain = useMutation({ mutationFn: (id: string) => recruitApi.explainCandidate(id), onSuccess: () => refresh(jobId), onError: fail("Could not explain the fit") });
  return { note, dropNote, refreshProfile, explain };
}

export function usePostingActions(jobId: string) {
  const refresh = useRefreshJob();
  const prepare = useMutation({ mutationFn: (company: string) => recruitApi.prepareLinkedIn(jobId, company), onSuccess: () => { refresh(jobId); toast.success("Draft ready on LinkedIn", { description: "It is not public yet. Check it, then publish." }); }, onError: fail("Could not prepare the posting") });
  const publish = useMutation({
    mutationFn: () => recruitApi.publishLinkedIn(jobId),
    onSuccess: (j) => { refresh(jobId); if (j.checkpoint) toast.warning("LinkedIn asked for a check", { description: "Open LinkedIn on the account to finish the check, then try again." }); else toast.success("The job is live on LinkedIn"); },
    onError: fail("Could not publish the posting"),
  });
  const close = useMutation({ mutationFn: () => recruitApi.closeLinkedIn(jobId), onSuccess: () => { refresh(jobId); toast.success("Posting closed on LinkedIn"); }, onError: fail("Could not close the posting") });
  const applicants = useMutation({
    mutationFn: () => recruitApi.importApplicants(jobId),
    onSuccess: (r) => { refresh(jobId); toast.success(r.found ? `${r.added} new applicants added` : "No applicants yet", { description: r.found ? `${r.found} found${r.already_in_job ? `, ${r.already_in_job} already in this job` : ""}${r.more ? ". Import again for more." : "."}` : undefined }); },
    onError: fail("Could not import applicants"),
  });
  return { prepare, publish, close, applicants };
}
