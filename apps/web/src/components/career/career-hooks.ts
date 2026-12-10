/**
 * TanStack Query hooks over careerApi. Every key starts with ["career", workspaceId]; a write reads the Career data of the workspace again (it is one
 * person's data and small), so the home tiles, the board and the card always agree.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import {
  careerApi,
  type AiKind,
  type ApplicationPatch,
  type ContactRole,
  type ContactStatus,
  type JobFilters,
  type NewApplication,
  type ProfilePatch,
  type Stage,
} from "@/lib/api/career-api";

/** The Career suite is off for this workspace (or the API is older than this page): the server answers 403 or 404. */
export const isUnavailable = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404);
const retry = (n: number, e: unknown) => !(e instanceof ApiError && e.status < 500) && n < 1;

export function useCareerKey() {
  const { workspaceId } = useWorkspace();
  return { workspaceId, key: (...parts: unknown[]) => ["career", workspaceId, ...parts] as const };
}

export function useInvalidateCareer() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return () => qc.invalidateQueries({ queryKey: ["career", workspaceId] });
}

export function useCareerHome() {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("home"), enabled: !!workspaceId, queryFn: ({ signal }) => careerApi.home(signal), retry });
}

export function useCareerProfile() {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("profile"), enabled: !!workspaceId, queryFn: ({ signal }) => careerApi.profile(signal), retry });
}

export function useProfileTips() {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("profile-tips"), enabled: !!workspaceId, queryFn: ({ signal }) => careerApi.profileTips(signal), retry });
}

export function useSearches() {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("searches"), enabled: !!workspaceId, queryFn: ({ signal }) => careerApi.searches(signal), retry });
}

export function useAlertJobs(enabled = true) {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("alerts"), enabled: !!workspaceId && enabled, queryFn: ({ signal }) => careerApi.alertJobs(signal), retry });
}

export function useJob(linkedinJobId: string | null) {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("job", linkedinJobId), enabled: !!workspaceId && !!linkedinJobId, queryFn: ({ signal }) => careerApi.job(linkedinJobId as string, signal), retry, staleTime: 10 * 60_000 });
}

export function useApplications(stage?: Stage) {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("applications", stage ?? "all"), enabled: !!workspaceId, queryFn: ({ signal }) => careerApi.applications(stage, signal), retry });
}

export function useApplication(id: string | null) {
  const { workspaceId, key } = useCareerKey();
  return useQuery({ queryKey: key("application", id), enabled: !!workspaceId && !!id, queryFn: ({ signal }) => careerApi.application(id as string, signal), retry });
}

/** One mutation that reads the Career data again when it is done (success or not: a failed write must not leave stale numbers). */
function useCareerMutation<V, R>(fn: (v: V) => Promise<R>) {
  const invalidate = useInvalidateCareer();
  return useMutation({ mutationFn: fn, onSettled: () => invalidate() });
}

export const useSaveProfile = () => useCareerMutation((p: ProfilePatch) => careerApi.saveProfile(p));
export const useReadLinkedIn = () => useCareerMutation(() => careerApi.readLinkedIn());
export const useWriteProfileTips = () => useCareerMutation(() => careerApi.writeProfileTips());

export const useSearchJobs = () => useMutation({ mutationFn: (v: { filters: JobFilters; cursor?: string | null }) => careerApi.searchJobs(v.filters, v.cursor) });
export const useCreateSearch = () => useCareerMutation((b: { name?: string | null; filters: JobFilters; alert_enabled?: boolean }) => careerApi.createSearch(b));
export const usePatchSearch = () => useCareerMutation((v: { id: string; name?: string; filters?: JobFilters; alert_enabled?: boolean }) => careerApi.patchSearch(v.id, { name: v.name, filters: v.filters, alert_enabled: v.alert_enabled }));
export const useDeleteSearch = () => useCareerMutation((id: string) => careerApi.deleteSearch(id));
export const useMarkJob = () => useCareerMutation((v: { id: string; seen?: boolean; dismissed?: boolean }) => careerApi.markJob(v.id, { seen: v.seen, dismissed: v.dismissed }));

export const useCreateApplication = () => useCareerMutation((b: NewApplication) => careerApi.createApplication(b));
export const usePatchApplication = () => useCareerMutation((v: { id: string; patch: ApplicationPatch }) => careerApi.patchApplication(v.id, v.patch));
export const useDeleteApplication = () => useCareerMutation((id: string) => careerApi.deleteApplication(id));
export const useAddNote = () => useCareerMutation((v: { id: string; body: string }) => careerApi.addNote(v.id, v.body));
export const useMatch = () => useCareerMutation((id: string) => careerApi.match(id));
export const useWriteAi = () => useCareerMutation((v: { id: string; kind: AiKind }) => careerApi.writeAi(v.id, v.kind));
export const useFindPeople = () => useCareerMutation((id: string) => careerApi.findPeople(id));
export const useSaveList = () => useCareerMutation((v: { id: string; contactIds: string[]; name?: string | null }) => careerApi.saveList(v.id, v.contactIds, v.name));
export const usePatchContact = () => useCareerMutation((v: { id: string; status?: ContactStatus; role?: ContactRole }) => careerApi.patchContact(v.id, { status: v.status, role: v.role }));
export const useDeleteContact = () => useCareerMutation((id: string) => careerApi.deleteContact(id));
export const useWriteNote = () => useCareerMutation((id: string) => careerApi.writeNote(id));
export const useSendNote = () => useCareerMutation((id: string) => careerApi.sendNote(id));

/** What kind of failure this is, so the notice can point to the right fix. */
export type FailureKind = "credits" | "no_account" | "budget" | "rate" | "viewer" | "unavailable" | "other";
export function failureOf(err: unknown): { kind: FailureKind; message: string } {
  const message = err instanceof Error && err.message ? err.message : "Something went wrong. Try again.";
  if (!(err instanceof ApiError)) return { kind: "other", message };
  if (err.status === 402 || err.code === "ai_credits_exhausted") return { kind: "credits", message };
  if (err.code === "no_linkedin_account") return { kind: "no_account", message };
  if (err.code === "linkedin_budget") return { kind: "budget", message };
  if (err.status === 429) return { kind: "rate", message };
  if (err.status === 403) return { kind: "viewer", message };
  if (err.status === 404 && err.code === "not_found" && /^Not found$/i.test(message)) return { kind: "unavailable", message };
  return { kind: "other", message };
}
