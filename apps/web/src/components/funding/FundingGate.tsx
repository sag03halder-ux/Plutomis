import { useEffect } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { PageLoader } from "@/components/PageLoader";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useFundingSuite } from "@/hooks/useFundingSuite";

/**
 * Wraps the funding routes. While the workspace's answer is on its way it shows the page loader; with the Funding suite off it sends the person to Today
 * (where an address that does not exist for a signed-in person also ends up); with it on it renders the page.
 * While it waits, the page's code and first data are loaded at the same time (instead of one after the other once the answer is in). Nothing is shown
 * from them until the answer says the suite is on. The warm-up code is loaded on demand, so it adds nothing to the app's main bundle.
 */
export function FundingGate({ children }: { children: React.ReactNode }) {
  const { enabled, loading } = useFundingSuite();
  const { workspaceId } = useWorkspace();
  const { pathname } = useLocation();
  const qc = useQueryClient();
  useEffect(() => {
    if (!loading || !workspaceId || !pathname.startsWith("/raise")) return;
    import("@/components/raise/raise-hooks").then((m) => m.prefetchRaise(qc, workspaceId, pathname)).catch(() => undefined);
  }, [loading, workspaceId, pathname, qc]);
  if (loading) return <PageLoader />;
  if (!enabled) return <Navigate to="/" replace />;
  return <>{children}</>;
}
