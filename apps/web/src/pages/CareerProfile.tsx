"use client";

/**
 * Career profile: what the person wants, their resume text, their own LinkedIn profile as last read, and profile tips. Private to the person. The AI only
 * uses facts from here; Plutomis never edits LinkedIn.
 */
import { PageContainer, PageHeader, StatusBadge } from "@/components/ds";
import { CareerTabs } from "@/components/career/CareerTabs";
import { CardsSkeleton, CareerError, ReadOnlyNote } from "@/components/career/CareerStates";
import { useCareerProfile } from "@/components/career/career-hooks";
import { LinkedInTipsPanel } from "@/components/career/LinkedInTipsPanel";
import { ProfileForm } from "@/components/career/ProfileForm";
import { useWorkspaceRole } from "@/hooks/useCrm";

export default function CareerProfile() {
  const { canWrite } = useWorkspaceRole();
  const q = useCareerProfile();
  const c = q.data?.completeness;
  return (
    <PageContainer width="wide">
      <div className="flex min-w-0 flex-col gap-6 pb-8">
        <PageHeader
          title="Career profile"
          documentTitle="Career profile"
          status={c ? <StatusBadge tone={c.done === c.total ? "success" : "neutral"}>{c.done} of {c.total} ready</StatusBadge> : undefined}
          description="What you want and what you have done. The fit checks and every draft use only these facts."
          tabs={<CareerTabs />}
        />
        {!canWrite && <ReadOnlyNote />}
        {q.isError ? (
          <CareerError error={q.error} what="your career profile" onRetry={() => q.refetch()} />
        ) : q.isLoading || !q.data ? (
          <CardsSkeleton label="Loading your career profile" count={3} />
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] [&>*]:min-w-0">
            <ProfileForm profile={q.data.profile} canWrite={canWrite} />
            <LinkedInTipsPanel answer={q.data} canWrite={canWrite} />
          </div>
        )}
      </div>
    </PageContainer>
  );
}
