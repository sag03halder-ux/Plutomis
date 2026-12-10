"use client";

/** Recruit > New job. Saving creates the job and its own list; the next stop is the Sourcing tab. Nothing is posted or sent. */
import { useNavigate, useSearchParams } from "react-router-dom";
import { useRecruitAgency } from "@/hooks/useRecruitAgency";
import { PageContainer, PageHeader } from "@/components/ds";
import { JobForm } from "@/components/recruit/JobForm";
import { useCreateJob } from "@/components/recruit/recruit-hooks";
import { useWorkspaceRole } from "@/hooks/useCrm";

export default function RecruitJobNew() {
  const navigate = useNavigate();
  const { canWrite } = useWorkspaceRole();
  const create = useCreateJob();
  const { agency } = useRecruitAgency();
  const [sp] = useSearchParams();
  return (
    <PageContainer width="narrow">
      <PageHeader
        title="New job"
        documentTitle="New job"
        breadcrumb={[{ label: "Jobs", to: "/recruit" }, { label: "New job" }]}
        description="Describe the role once. The must-haves drive the candidate search and the fit check for everyone you add."
      />
      {canWrite ? (
        <JobForm
          key={agency ? "agency" : "in-house"}
          saving={create.isPending}
          canWrite
          agency={agency}
          clientId={agency ? sp.get("client") : null}
          submitLabel="Create job"
          onCancel={() => navigate("/recruit")}
          onSubmit={(body) => create.mutate(body, { onSuccess: (job) => navigate(`/recruit/jobs/${job.id}?tab=source`) })}
        />
      ) : (
        <p className="text-sm text-muted-foreground" role="status">Your role can view jobs but not create them. Ask an owner or member.</p>
      )}
    </PageContainer>
  );
}
