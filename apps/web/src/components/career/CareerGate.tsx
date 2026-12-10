import { Navigate } from "react-router-dom";
import { PageLoader } from "@/components/PageLoader";
import { useCareerSuite } from "@/hooks/useCareerSuite";

/**
 * Wraps the Career routes. While the workspace's answer is on its way it shows the page loader; with the Career suite off it sends the person to Today
 * (where an address that does not exist for a signed-in person also ends up); with it on it renders the page.
 */
export function CareerGate({ children }: { children: React.ReactNode }) {
  const { enabled, loading } = useCareerSuite();
  if (loading) return <PageLoader />;
  if (!enabled) return <Navigate to="/" replace />;
  return <>{children}</>;
}
