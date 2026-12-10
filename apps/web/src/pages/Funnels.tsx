"use client";

/**
 * Funnels: how far leads get from import to a reply, a meeting or a won deal. Tabs: Outreach funnel (the built-in one, for the whole
 * workspace or one campaign or lead sheet), Mine and Shared (saved funnels you build with the builder), and Compare (two funnels side by
 * side). The choices live in the URL (/funnels?tab=mine, /funnels?campaign=<id>&range=30d&by=campaign) so a view can be linked.
 */
import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { FunnelCompare } from "@/components/funnel/FunnelCompare";
import { FunnelLibrary, NewFunnelMenu } from "@/components/funnel/FunnelLibrary";
import { FunnelView } from "@/components/funnel/FunnelView";
import { FundraisingTab } from "@/components/funnel/FundraisingTab";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFundingSuite } from "@/hooks/useFundingSuite";
import { controlsFromParams, paramsFromControls, type FunnelControls } from "@/lib/funnel";

const TABS = ["builtin", "mine", "shared", "compare", "fundraising"] as const;
type Tab = (typeof TABS)[number];

export default function FunnelsPage() {
  const [sp, setSp] = useSearchParams();
  // the Fundraising tab belongs to the Funding suite: a workspace without it has no such tab (?tab=fundraising opens the Outreach funnel)
  const { enabled: funding } = useFundingSuite();
  const asked = sp.get("tab") ?? "";
  const tab: Tab = (TABS as readonly string[]).includes(asked) && (asked !== "fundraising" || funding) ? (asked as Tab) : "builtin";
  // read once: the component keeps the live controls and writes them back to the URL
  // the workspace page opens broken down by campaign (that is what lets it name the best campaign); a link can choose otherwise
  const initial = useMemo(() => {
    const c = controlsFromParams(sp);
    return !sp.has("by") && !c.campaign && !c.sheet ? { ...c, breakdown: "campaign" as const } : c;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onControlsChange = useCallback((c: FunnelControls) => setSp(paramsFromControls(c), { replace: true }), [setSp]);
  const setTab = (t: string) => setSp(t === "builtin" ? new URLSearchParams() : new URLSearchParams({ tab: t }), { replace: true });

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Funnels</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">How far your leads get, from import to a meeting or a deal, how long each step takes and where they stop. Click any number or bar to open exactly those people. Build your own funnel with the steps and rules you care about.</p>
        </div>
        <NewFunnelMenu />
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto w-full flex-wrap justify-start sm:w-auto">
          <TabsTrigger value="builtin">Outreach funnel</TabsTrigger>
          <TabsTrigger value="mine">Mine</TabsTrigger>
          <TabsTrigger value="shared">Shared</TabsTrigger>
          <TabsTrigger value="compare">Compare</TabsTrigger>
          {funding && <TabsTrigger value="fundraising">Fundraising</TabsTrigger>}
        </TabsList>
        <TabsContent value="builtin" className="mt-4">{tab === "builtin" && <FunnelView initial={initial} onControlsChange={onControlsChange} />}</TabsContent>
        <TabsContent value="mine" className="mt-4">{tab === "mine" && <FunnelLibrary scope="mine" />}</TabsContent>
        <TabsContent value="shared" className="mt-4">{tab === "shared" && <FunnelLibrary scope="shared" />}</TabsContent>
        <TabsContent value="compare" className="mt-4">{tab === "compare" && <FunnelCompare />}</TabsContent>
        <TabsContent value="fundraising" className="mt-4">{tab === "fundraising" && funding && <FundraisingTab />}</TabsContent>
      </Tabs>
    </div>
  );
}
