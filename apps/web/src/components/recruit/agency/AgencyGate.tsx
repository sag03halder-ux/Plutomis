import { Building2 } from "lucide-react";
import { EmptyState, PageContainer } from "@/components/ds";
import { PageLoader } from "@/components/PageLoader";
import { useRecruitAgency } from "@/hooks/useRecruitAgency";

/**
 * Wraps the agency pages (inside RecruitGate): the loader while the setting is on its way, a calm "agency mode is off" page when it is off (an old link,
 * or the setting was just turned off), the page when it is on.
 */
export function AgencyGate({ children }: { children: React.ReactNode }) {
  const { agency, loading } = useRecruitAgency();
  if (loading) return <PageLoader />;
  if (!agency) {
    return (
      <PageContainer>
        <EmptyState
          icon={Building2}
          title="Agency mode is off"
          description="Clients, the talent pool, placements and Find clients are part of agency mode. A workspace owner or admin can turn it on in Recruit settings, on the Jobs page."
          action={{ label: "Go to jobs", href: "/recruit" }}
          className="rounded-xl border border-dashed py-14"
        />
      </PageContainer>
    );
  }
  return <>{children}</>;
}
