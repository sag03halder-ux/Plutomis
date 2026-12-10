"use client";

/** Step 1 of the raise, "Your round": the pitch deck and the raise profile on one screen (what you are raising, your company, traction and detail, with the Business Profile shown read only). */
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PageContainer, PageHeader } from "@/components/ds";
import { DeckCard } from "@/components/raise/DeckCard";
import { ProfileForm } from "@/components/raise/ProfileForm";
import { RaiseNav } from "@/components/raise/RaiseNav";
import { CardsSkeleton, RaiseError } from "@/components/raise/RaiseStates";
import { useRaiseProfile } from "@/components/raise/raise-hooks";
import { useRaiseDeck } from "@/components/raise/deck-hooks";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { saveRaiseProfile, type RaiseProfileInput } from "@/lib/api/funding-raise-api";
import { queryKeys } from "@/lib/query";

export default function RaiseProfilePage() {
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const qc = useQueryClient();
  const q = useRaiseProfile();
  const { hash } = useLocation();
  const deckReady = !!useRaiseDeck().data;
  // "Upload your deck" links here with #deck: bring the deck card into view once it is drawn
  useEffect(() => {
    if (hash !== "#deck") return;
    const t = window.setTimeout(() => document.getElementById("deck")?.scrollIntoView({ block: "center" }), 50);
    return () => window.clearTimeout(t);
  }, [hash, deckReady]);
  const save = useMutation({
    mutationFn: (p: RaiseProfileInput) => saveRaiseProfile(p),
    onSuccess: (answer) => {
      qc.setQueryData(queryKeys.fundingRaise.profile(workspaceId), answer);
      // the scores depend on the profile
      qc.invalidateQueries({ queryKey: [...queryKeys.fundingRaise.all(workspaceId), "matches"] });
      qc.invalidateQueries({ queryKey: queryKeys.fundingRaise.summary(workspaceId) });
      toast.success("Raise profile saved", { description: "Your matches use it from now on." });
    },
    onError: (e: Error) => toast.error("Could not save your raise profile", { description: e.message }),
  });

  return (
    <PageContainer width="narrow">
      <PageHeader title="Your round" documentTitle="Your round" description="What you are raising, who you are and your deck. Private to your workspace. Matches are ranked from it." tabs={<RaiseNav />} />
      <div className="space-y-4">
        <DeckCard canWrite={canWrite} />
        {q.isError ? (
          <RaiseError error={q.error} what="your raise profile" onRetry={() => q.refetch()} />
        ) : q.isLoading || !q.data ? (
          <CardsSkeleton label="Loading your raise profile" />
        ) : (
          <ProfileForm initial={q.data.profile} business={q.data.business} canWrite={canWrite} saving={save.isPending} onSave={(p) => save.mutate(p)} />
        )}
      </div>
    </PageContainer>
  );
}
