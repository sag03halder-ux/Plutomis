import { Navigate } from "react-router-dom";
import { PageLoader } from "@/components/PageLoader";
import { useRecruitSuite } from "@/hooks/useRecruitSuite";

/** Wraps the Recruit routes: the page loader while the answer is on its way, Today when the suite is off for the workspace, the page when it is on. */
export function RecruitGate({ children }: { children: React.ReactNode }) {
  const { enabled, loading } = useRecruitSuite();
  if (loading) return <PageLoader />;
  if (!enabled) return <Navigate to="/" replace />;
  return <>{children}</>;
}
