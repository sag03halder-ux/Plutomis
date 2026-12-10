import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import { createDeckLink, deleteDeck, getDeck, revokeDeckLink, uploadDeck, type DeckAnswer, type DeckLink } from "@/lib/api/funding-raise-deck-api";
import { queryKeys } from "@/lib/query";
import { isUnavailable } from "./raise-errors";

export function useRaiseDeck(enabled = true) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.fundingRaise.deck(workspaceId), enabled: !!workspaceId && enabled, queryFn: ({ signal }) => getDeck(signal), retry: (n, e) => !isUnavailable(e) && n < 1 });
}

/** Everything that reads the deck is read again after a change. */
function useRefreshDeck() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return (answer?: DeckAnswer) => {
    if (answer) qc.setQueryData(queryKeys.fundingRaise.deck(workspaceId), answer);
    else qc.invalidateQueries({ queryKey: queryKeys.fundingRaise.deck(workspaceId) });
    // the overview and the step bar show the deck and its views
    qc.invalidateQueries({ queryKey: queryKeys.fundingRaise.summary(workspaceId) });
  };
}

export function useUploadDeck(onProgress?: (fraction: number) => void) {
  const refresh = useRefreshDeck();
  return useMutation({
    mutationFn: (file: File) => uploadDeck(file, { onProgress }),
    onSuccess: (answer, file) => { refresh(answer); toast.success("Deck uploaded", { description: file.name }); },
    onError: (e: Error) => toast.error("Could not upload the deck", { description: e.message }),
  });
}
export function useRemoveDeck() {
  const refresh = useRefreshDeck();
  return useMutation({
    mutationFn: () => deleteDeck(),
    onSuccess: (r) => { refresh(); toast.success("Deck deleted", { description: r.links_revoked ? `${r.links_revoked} share ${r.links_revoked === 1 ? "link was" : "links were"} switched off.` : undefined }); },
    onError: (e: Error) => { toast.error("Could not delete the deck", { description: e instanceof ApiError && e.status === 404 ? "There is no deck to delete." : e.message }); refresh(); },
  });
}
export function useCreateLink(onDone?: (l: DeckLink) => void) {
  const refresh = useRefreshDeck();
  return useMutation({
    mutationFn: (input: { label?: string | null; expires_in_days?: number | null }) => createDeckLink(input),
    onSuccess: (l) => { refresh(); toast.success("Share link created"); onDone?.(l); },
    onError: (e: Error) => toast.error("Could not create the link", { description: e.message }),
  });
}
export function useRevokeLink() {
  const refresh = useRefreshDeck();
  return useMutation({
    mutationFn: (id: string) => revokeDeckLink(id),
    onSuccess: () => { refresh(); toast.success("Link switched off", { description: "Anyone who opens it now sees that it is not valid." }); },
    onError: (e: Error) => { toast.error("Could not switch the link off", { description: e.message }); refresh(); },
  });
}

/**
 * Whether the workspace has a pitch deck, for the editors that warn about {{deck_link}}. It asks the server only when `needed` is true (the text uses the
 * variable), so nothing else pays for it. true: a deck is uploaded. false: none, or the Raise area is not available here (a link could not be made
 * either way). null: not known yet.
 */
export function useHasDeck(needed: boolean): boolean | null {
  const q = useRaiseDeck(needed);
  if (!needed) return null;
  if (q.data) return !!q.data.deck;
  if (q.isError) return false;
  return null;
}
