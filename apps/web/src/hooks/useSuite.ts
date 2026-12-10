import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useCareerSuite } from "@/hooks/useCareerSuite";
import { useFundingSuite } from "@/hooks/useFundingSuite";
import { useRecruitSuite } from "@/hooks/useRecruitSuite";
import { useRecruitAgency } from "@/hooks/useRecruitAgency";
import { enabledSuites, readSuite, resolveSuite, soleOwner, switchTarget, writeSuite, type SuiteFlags, type SuiteId } from "@/lib/funding-suite";

/**
 * The suite the sidebar shows, and a function to change it. `flags` are the workspace's suite flags (Funding, Recruit, Career) and `suites` the suites that
 * are on, in the switcher's order; with every flag off the suite is always "outreach" and the switcher is not drawn (`suites` has one entry). A page that
 * only one suite lists sets the choice (so a shared page opened next keeps that suite).
 */
export function useSuite(): { flags: SuiteFlags; suites: SuiteId[]; suite: SuiteId; setSuite: (next: SuiteId) => void } {
  const { enabled: funding } = useFundingSuite();
  const { enabled: recruit } = useRecruitSuite();
  const { enabled: career } = useCareerSuite();
  // Recruit's agency mode (asked only with Recruit on): its sidebar lists the agency pages
  const { agency } = useRecruitAgency();
  const flags = useMemo<SuiteFlags>(() => ({ funding, recruit, career, agency }), [funding, recruit, career, agency]);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [stored, setStored] = useState<SuiteId | null>(readSuite);
  const suite = resolveSuite(pathname, stored, flags);
  const suites = useMemo(() => enabledSuites(flags), [flags]);

  const owner = suites.length > 1 ? soleOwner(pathname, flags) : null;
  useEffect(() => {
    if (owner && owner !== stored) {
      setStored(owner);
      writeSuite(owner);
    }
  }, [owner, stored]);

  const setSuite = useCallback(
    (next: SuiteId) => {
      setStored(next);
      writeSuite(next);
      const to = switchTarget(pathname, next, flags);
      if (to) navigate(to);
    },
    [pathname, navigate, flags],
  );

  return { flags, suites, suite, setSuite };
}
