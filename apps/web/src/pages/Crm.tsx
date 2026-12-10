"use client";

/**
 * CRM shell: the page header and the People | Companies | Deals tab bar. The tab is the route
 * (/crm/people, /crm/companies, /crm/deals), so a tab can be linked and the back button works.
 */

import { useCallback, useEffect, useRef } from "react";
import { Link, Navigate, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { Plus, Settings2 } from "lucide-react";
import { PageContainer, PageHeader } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { DealsBoard } from "@/components/crm/DealsBoard";
import { RecordList } from "@/components/crm/RecordList";
import { paramsFromScope, parseOutreachParams, writeOutreachParams, type OutreachParams, type PeopleView } from "@/components/crm/outreach-state";
import type { SavedView } from "@/lib/api/crm-api";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { cn } from "@/lib/utils";

const TABS = [
  { to: "/crm/people", label: "People" },
  { to: "/crm/companies", label: "Companies" },
  { to: "/crm/deals", label: "Deals" },
] as const;

export default function CrmLayoutPage() {
  const { pathname } = useLocation();
  const { isAdmin, canWrite } = useWorkspaceRole();
  const section = pathname.startsWith("/crm/companies") ? "Companies" : pathname.startsWith("/crm/deals") ? "Deals" : "People";
  const blurb: Record<string, string> = {
    People: "Everyone behind your leads. See who replied and who is still waiting, and keep the notes, properties and tags your team adds.",
    Companies: "The companies your people work at, with who is there and what is open.",
    Deals: "The deals your team is working, by stage.",
  };
  return (
    <PageContainer width="wide">
      <PageHeader
        title={section}
        description={blurb[section]}
        actions={
          <>
            {isAdmin && (
              <Button asChild variant="outline">
                <Link to="/settings/crm" aria-label="CRM settings"><Settings2 /> <span className="hidden sm:inline">CRM settings</span></Link>
              </Button>
            )}
            {canWrite && (
              <Button asChild>
                <Link to="/lists?new=true"><Plus /> Add leads</Link>
              </Button>
            )}
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div role="tablist" aria-label="CRM sections" className="flex min-w-0 gap-1 overflow-x-auto">
          {TABS.map((t) => {
            const active = pathname === t.to || pathname.startsWith(`${t.to}/`);
            return (
              <Link
                key={t.to}
                to={t.to}
                role="tab"
                aria-selected={active}
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                  active ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {t.label}
              </Link>
            );
          })}
        </div>
        {pathname === "/crm/people" && <PeopleViewSwitch />}
      </div>

      <Outlet />
    </PageContainer>
  );
}

/** /crm keeps its query, so /crm?view=outreach lands on the Outreach view. */
export const CrmIndexRedirect = () => {
  const { search } = useLocation();
  return <Navigate to={`/crm/people${search}`} replace />;
};

const PEOPLE_VIEWS: { value: PeopleView; label: string }[] = [
  { value: "all", label: "All people" },
  { value: "outreach", label: "Outreach" },
];

/** The All people | Outreach switch. It sits on the tab row, so it is only shown on the People tab. */
function PeopleViewSwitch() {
  const [sp, setSp] = useSearchParams();
  const current = parseOutreachParams(sp).view;
  return (
    <div role="tablist" aria-label="People views" className="inline-flex shrink-0 gap-1 rounded-lg bg-muted p-1">
      {PEOPLE_VIEWS.map((v) => (
        <button
          key={v.value}
          type="button"
          role="tab"
          aria-selected={current === v.value}
          onClick={() => current !== v.value && setSp((cur) => writeOutreachParams(cur, { view: v.value }))}
          className={cn(
            "rounded-md px-3 py-1 text-sm font-medium transition-colors",
            current === v.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

/** People, with a switch between the plain list and the Outreach view (what the Lead Tracker used to be). */
export const CrmPeopleTab = () => {
  const [sp, setSp] = useSearchParams();
  const params = parseOutreachParams(sp);
  const change = useCallback(
    (next: Partial<OutreachParams>) => setSp((cur) => writeOutreachParams(cur, next), { replace: next.view === undefined }),
    [setSp],
  );
  // A saved view that selects a lead sheet or a campaign belongs to the Outreach view: picking one in All people opens it there.
  const pendingView = useRef<SavedView | null>(null);
  useEffect(() => {
    pendingView.current = null;
  });
  const openInOutreach = useCallback(
    (view: SavedView) => {
      pendingView.current = view;
      setSp((cur) => writeOutreachParams(writeOutreachParams(cur, { view: "outreach" }), { statuses: [], ...paramsFromScope(view.filters ?? {}) }));
    },
    [setSp],
  );
  // A link from the calendar (/crm/people?view=outreach&q=<name>&open=<row id>) opens that lead's modal once its row has loaded.
  const openId = sp.get("open");
  const onOpened = useCallback(
    () =>
      setSp((cur) => {
        const next = new URLSearchParams(cur);
        next.delete("open");
        return next;
      }, { replace: true }),
    [setSp],
  );
  return params.view === "outreach" ? (
    <RecordList key="outreach" kind="person" outreach={{ params, onChange: change, openId, onOpened }} initialView={pendingView.current} />
  ) : (
    <RecordList key="all" kind="person" scope={{ params, onChange: change }} onOpenInOutreach={openInOutreach} />
  );
};
export const CrmCompaniesTab = () => <RecordList kind="company" />;
export const CrmDealsTab = () => <DealsBoard />;
