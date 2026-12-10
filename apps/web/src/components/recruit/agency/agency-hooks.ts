/** Data hooks of Recruit's agency mode (TanStack Query). Every write shows a toast; nothing here sends a message to anyone. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useAuth } from "@/contexts/AuthContext";
import { recruitSettingsKey } from "@/hooks/useRecruitAgency";
import { agencyApi, type ClientInput, type ClientStatus, type InvoiceStatus, type PlacementInput, type ShareField } from "@/lib/api/recruit-agency-api";

export const agencyKeys = {
  clients: (ws: string | null, f: object = {}) => ["recruit", ws, "clients", f] as const,
  client: (ws: string | null, id: string) => ["recruit", ws, "client", id] as const,
  pool: (ws: string | null, f: object) => ["recruit", ws, "pool", f] as const,
  shortlists: (ws: string | null, jobId: string) => ["recruit", ws, "shortlists", jobId] as const,
  shortlist: (ws: string | null, id: string) => ["recruit", ws, "shortlist", id] as const,
  candidateAgency: (ws: string | null, id: string) => ["recruit", ws, "candidate-agency", id] as const,
  placements: (ws: string | null, f: object) => ["recruit", ws, "placements", f] as const,
  summary: (ws: string | null, f: object) => ["recruit", ws, "summary", f] as const,
  leads: (ws: string | null, f: object) => ["recruit", ws, "bd-leads", f] as const,
};

const fail = (what: string) => (e: Error) => toast.error(what, { description: e.message });

/** Everything agency data can move: every recruit query of the workspace (jobs, pipelines, pool, clients, placements) is refreshed. */
function useRefresh() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return () => void qc.invalidateQueries({ queryKey: ["recruit", workspaceId] });
}

/** Member names by id, and "You" for the person signed in. */
export function useMemberNames() {
  const members = useWorkspaceMembers();
  const { user } = useAuth();
  const byId = new Map((members.data ?? []).map((m) => [m.user_id, m.name] as const));
  return {
    members: members.data ?? [],
    me: user?.id ?? null,
    nameOf: (id: string | null | undefined) => (!id ? "Nobody" : id === user?.id ? "You" : byId.get(id) ?? "A former member"),
  };
}

export function useSetAgencyMode() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: (on: boolean) => agencyApi.setAgencyMode(on),
    onSuccess: (s) => {
      qc.setQueryData(recruitSettingsKey(workspaceId), s);
      void qc.invalidateQueries({ queryKey: ["recruit", workspaceId] });
      toast.success(s.agency_mode ? "Agency mode is on" : "Agency mode is off", {
        description: s.agency_mode
          ? `Clients, the talent pool, shortlists and placements are ready.${s.pool_added ? ` ${s.pool_added} people from your jobs are in the pool.` : ""}`
          : "Your clients, shortlists and placements are kept. Turn it on again to see them.",
      });
    },
    onError: fail("Could not change the setting"),
  });
}

export function useClients(f: { q?: string; status?: ClientStatus; owner_id?: string } = {}, enabled = true) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.clients(workspaceId, f), queryFn: ({ signal }) => agencyApi.clients(f, signal), enabled: !!workspaceId && enabled, placeholderData: (p) => p, retry: false });
}
export function useClient(id: string | undefined) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.client(workspaceId, id ?? ""), queryFn: ({ signal }) => agencyApi.client(id!, signal), enabled: !!workspaceId && !!id, retry: false });
}
export function useSaveClient() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: ClientInput }) => (id ? agencyApi.updateClient(id, body) : agencyApi.createClient(body)),
    onSuccess: (r, v) => { refresh(); toast.success(v.id ? "Client saved" : `${r.client.name} added`); },
    onError: fail("Could not save the client"),
  });
}
export function useDeleteClient() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) => agencyApi.deleteClient(id),
    onSuccess: (r) => { refresh(); toast.success("Client deleted", { description: r.jobs_unlinked ? `${r.jobs_unlinked} jobs stay, without a client.` : undefined }); },
    onError: fail("Could not delete the client"),
  });
}

export type PoolFilters = { q?: string; owner_id?: string; in_jobs?: "any" | "none" | "some"; open_to_work?: boolean; offset?: number };
export function usePool(f: PoolFilters) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.pool(workspaceId, f), queryFn: ({ signal }) => agencyApi.pool({ ...f, limit: 50 }, signal), enabled: !!workspaceId, placeholderData: (p) => p, retry: false });
}
export function useReassignPerson() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: ({ id, owner }: { id: string; owner: string | null }) => agencyApi.reassignPerson(id, owner), onSuccess: () => { refresh(); toast.success("Owner changed"); }, onError: fail("Could not change the owner") });
}
export function useAddPoolToJob() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: ({ jobId, ids }: { jobId: string; ids: string[] }) => agencyApi.addPoolToJob(jobId, ids), onSuccess: () => refresh(), onError: fail("Could not add to the job") });
}

export function useShortlists(jobId: string) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.shortlists(workspaceId, jobId), queryFn: ({ signal }) => agencyApi.shortlists(jobId, signal), enabled: !!workspaceId, retry: false });
}
export function useShortlist(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.shortlist(workspaceId, id ?? ""), queryFn: ({ signal }) => agencyApi.shortlist(id!, signal), enabled: !!workspaceId && !!id, retry: false });
}
export function useShortlistActions() {
  const refresh = useRefresh();
  const create = useMutation({
    mutationFn: ({ jobId, body }: { jobId: string; body: { title?: string; candidate_ids?: string[]; hide_names?: boolean } }) => agencyApi.createShortlist(jobId, body),
    onSuccess: () => { refresh(); toast.success("Shortlist created", { description: "Write a short note for each candidate, then share it." }); },
    onError: fail("Could not create the shortlist"),
  });
  const update = useMutation({ mutationFn: ({ id, body }: { id: string; body: { title?: string; intro?: string | null; hide_names?: boolean; fields?: ShareField[] } }) => agencyApi.updateShortlist(id, body), onSuccess: () => refresh(), onError: fail("Could not save the shortlist") });
  const remove = useMutation({ mutationFn: (id: string) => agencyApi.deleteShortlist(id), onSuccess: () => { refresh(); toast.success("Shortlist deleted", { description: "Its link stopped working." }); }, onError: fail("Could not delete the shortlist") });
  const addItems = useMutation({ mutationFn: ({ id, ids }: { id: string; ids: string[] }) => agencyApi.addItems(id, ids), onSuccess: (r) => { refresh(); toast.success(r.added === 1 ? "1 candidate added" : `${r.added} candidates added`); }, onError: fail("Could not add candidates") });
  const updateItem = useMutation({ mutationFn: ({ id, itemId, body }: { id: string; itemId: string; body: { note?: string | null; fields?: ShareField[] | null; name_revealed?: boolean }; success?: string }) => agencyApi.updateItem(id, itemId, body), onSuccess: (_r, v) => { refresh(); if (v.success) toast.success(v.success); }, onError: fail("Could not save") });
  const removeItem = useMutation({ mutationFn: ({ id, itemId }: { id: string; itemId: string }) => agencyApi.removeItem(id, itemId), onSuccess: () => refresh(), onError: fail("Could not remove the candidate") });
  const draft = useMutation({ mutationFn: ({ id, itemId }: { id: string; itemId: string }) => agencyApi.draftNote(id, itemId), onError: fail("Could not draft the note") });
  const createLink = useMutation({ mutationFn: ({ id, days }: { id: string; days?: number }) => agencyApi.createLink(id, days), onSuccess: () => refresh(), onError: fail("Could not make the link") });
  const updateLink = useMutation({ mutationFn: ({ linkId, days }: { linkId: string; days: number }) => agencyApi.updateLink(linkId, days), onSuccess: () => { refresh(); toast.success("Expiry changed"); }, onError: fail("Could not change the expiry") });
  const revokeLink = useMutation({ mutationFn: (linkId: string) => agencyApi.revokeLink(linkId), onSuccess: () => { refresh(); toast.success("Link revoked", { description: "The client now sees that the link is no longer active." }); }, onError: fail("Could not revoke the link") });
  return { create, update, remove, addItems, updateItem, removeItem, draft, createLink, updateLink, revokeLink };
}

export function useCandidateAgency(id: string | null, enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.candidateAgency(workspaceId, id ?? ""), queryFn: ({ signal }) => agencyApi.candidateAgency(id!, signal), enabled: !!workspaceId && !!id && enabled, retry: false });
}
export function useSavePlacement() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: ({ candidateId, body }: { candidateId: string; body: PlacementInput }) => agencyApi.savePlacement(candidateId, body), onSuccess: (p) => { refresh(); toast.success(`${p.candidate_name ?? "Candidate"} placed`, { description: "Saved in Placements. No invoice is sent from here." }); }, onError: fail("Could not save the placement") });
}
export function usePlacements(f: { from?: string; to?: string; client_id?: string; recruiter_id?: string; invoice_status?: InvoiceStatus }) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.placements(workspaceId, f), queryFn: ({ signal }) => agencyApi.placements(f, signal), enabled: !!workspaceId, placeholderData: (p) => p, retry: false });
}
export function useRevenue(f: { from?: string; to?: string }) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.summary(workspaceId, f), queryFn: ({ signal }) => agencyApi.summary(f, signal), enabled: !!workspaceId, placeholderData: (p) => p, retry: false });
}
export function usePatchPlacement() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: ({ id, body }: { id: string; body: { invoice_status?: InvoiceStatus } }) => agencyApi.patchPlacement(id, body), onSuccess: () => { refresh(); toast.success("Placement saved"); }, onError: fail("Could not save the placement") });
}
export function useDeletePlacement() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => agencyApi.deletePlacement(id), onSuccess: () => { refresh(); toast.success("Placement deleted", { description: "The candidate's stage is unchanged." }); }, onError: fail("Could not delete the placement") });
}

export function useHiringFromLeads(f: { q?: string; days?: number }) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: agencyKeys.leads(workspaceId, f), queryFn: ({ signal }) => agencyApi.hiringFromLeads(f, signal), enabled: !!workspaceId, placeholderData: (p) => p, retry: false });
}
