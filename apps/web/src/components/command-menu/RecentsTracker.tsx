"use client";

import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useCurrentPage } from "@/components/ds/page-title";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { parseRecents, pushRecent, recentsKey } from "@/lib/recents";

/** Records the pages the person visits (after a short stay, so a redirect or a quick pass is not a visit) for the command menu's Recent group. */
export function RecentsTracker() {
  const { pathname, search } = useLocation();
  const page = useCurrentPage();
  const { workspaceId } = useWorkspace();

  useEffect(() => {
    if (!page || !workspaceId) return;
    const t = setTimeout(() => {
      try {
        const key = recentsKey(workspaceId);
        const next = pushRecent(parseRecents(localStorage.getItem(key)), { url: pathname + search, title: page });
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* storage unavailable: no recents */
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [pathname, search, page, workspaceId]);

  return null;
}
