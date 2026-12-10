"use client";

/**
 * One owner of document.title. PageHeader (or usePageTitle) names the page; routes that do not use it yet are named by
 * titleForPath. The format is "Page · Workspace · App". The page name is also shared (useCurrentPage) so the header's
 * pin button and the command menu's recents can use it.
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { formatDocumentTitle, titleForPath } from "@/lib/page-title";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useBrand } from "@/lib/BrandContext";

const SetTitleContext = createContext<((title: string | null) => void) | null>(null);
const CurrentPageContext = createContext<string | null>(null);

export function PageTitleProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { workspace } = useWorkspace();
  const { brand } = useBrand();
  const [override, setOverride] = useState<string | null>(null);
  const page = override ?? titleForPath(pathname);
  const title = useMemo(() => formatDocumentTitle(page, workspace?.name, brand.app_name), [page, workspace?.name, brand.app_name]);

  useEffect(() => {
    document.title = title;
    // BrandContext sets the bare app name for pages without a title; it leaves the title alone while this is set.
    document.documentElement.dataset.pageTitle = "1";
  }, [title]);
  useEffect(
    () => () => {
      delete document.documentElement.dataset.pageTitle;
    },
    [],
  );

  return (
    <SetTitleContext.Provider value={setOverride}>
      <CurrentPageContext.Provider value={page}>{children}</CurrentPageContext.Provider>
    </SetTitleContext.Provider>
  );
}

/** Names the current page in the browser tab. Safe outside the provider (does nothing). */
export function usePageTitle(title: string | null | undefined): void {
  const set = useContext(SetTitleContext);
  useEffect(() => {
    if (!set || !title) return;
    set(title);
    return () => set(null);
  }, [set, title]);
}

/** The current page's name ("Campaigns"), or null when the route has none. */
export function useCurrentPage(): string | null {
  return useContext(CurrentPageContext);
}
