import { safeLinkedInUrl } from "@/lib/safe-link";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Library, Route as RouteIcon, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { IntroDraftDialog } from "@/components/crm/IntroDraftDialog";
import { InfiniteListFooter } from "@/components/ds";
import { useWindowedList } from "@/hooks/useInfiniteList";
import { formatDay } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useFundingSuite } from "@/hooks/useFundingSuite";
import { ApiError } from "@/lib/api/http";
import { fundraisingIntroApi, type IntroPath, type IntroRoute, type IntroRouteKind } from "@/lib/api/fundraising-intro-api";
import { queryKeys } from "@/lib/query";
import { addWarmIntroTemplates } from "@/lib/warm-intro-templates";

export const ROUTE_LABELS: Record<IntroRouteKind, string> = {
  direct: "Direct connection",
  colleague: "Colleague at the fund",
  portfolio_founder: "Portfolio founder",
  mutual: "Shared connections",
};

/** The routes that name a person the founder could ask for an introduction. */
export const connectorsOf = (routes: IntroRoute[]) => routes.filter((r) => (r.kind === "portfolio_founder" || r.kind === "colleague") && !!r.lead_id);

function RouteRow({ route, best }: { route: IntroRoute; best?: boolean }) {
  return (
    <li className={best ? "rounded-lg border border-primary/30 bg-primary/5 p-3" : "py-2 first:pt-0 last:pb-0"} data-testid={best ? "intro-best-route" : "intro-route"}>
      <div className="flex flex-wrap items-center gap-2">
        {best && <Badge>Best route</Badge>}
        <span className="text-xs font-medium text-muted-foreground">{ROUTE_LABELS[route.kind]}</span>
      </div>
      <p className="mt-1 text-sm font-medium">{route.name ?? ROUTE_LABELS[route.kind]}</p>
      <p className="text-sm text-muted-foreground">{route.why}</p>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {route.person_id && <Link to={`/crm/people/${route.person_id}`} className="font-medium text-primary hover:underline">Open record</Link>}
        {safeLinkedInUrl(route.profile_url) && (
          <a href={safeLinkedInUrl(route.profile_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
            {route.kind === "mutual" ? "See who on LinkedIn" : "Open on LinkedIn"} <ExternalLink className="size-3" aria-hidden />
          </a>
        )}
      </div>
    </li>
  );
}

function Body({ path, canWrite, workspaceId }: { path: IntroPath; canWrite: boolean; workspaceId: string | null }) {
  const [draftOpen, setDraftOpen] = useState(false);
  const qc = useQueryClient();
  const connectors = connectorsOf(path.routes);
  const [best, ...others] = path.routes;
  const notConnected = path.portfolio_founders.filter((f) => !f.connected);
  // both lists show 50 and reveal 50 more as they scroll (the server sent them whole, bounded)
  const otherRoutes = useWindowedList(others);
  const founders = useWindowedList(notConnected);
  const addTemplates = useMutation({
    mutationFn: () => addWarmIntroTemplates(workspaceId ?? ""),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId] });
      toast.success(r.added.length > 0 ? "Added to your Message library" : "Already in your Message library", { description: "Find it under Templates. Nothing is sent." });
    },
    onError: (e: Error) => toast.error("Could not add the templates", { description: e.message }),
  });
  const investorName = path.investor_person?.name ?? path.lead.name;

  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        The shortest way to {investorName}{path.fund.name ? ` at ${path.fund.name}` : ""}, from the LinkedIn connections already in Plutomis.
      </p>

      {best ? (
        <ul className="space-y-2">
          <RouteRow route={best} best />
          {others.length > 0 && (
            <li>
              <p className="mb-1 mt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Other routes</p>
              <ul className="divide-y">{otherRoutes.items.map((r, i) => <RouteRow key={`${r.kind}:${r.lead_id ?? i}`} route={r} />)}</ul>
              {otherRoutes.hasMore && <InfiniteListFooter compact loaded={otherRoutes.items.length} total={otherRoutes.total} hasMore onLoadMore={otherRoutes.loadMore} noun="routes" />}
            </li>
          )}
        </ul>
      ) : path.needs_connections ? (
        <div className="rounded-lg border border-dashed p-4 text-sm" data-testid="intro-empty-connections">
          <p className="font-medium">Import your LinkedIn connections to find paths</p>
          <p className="mt-1 text-muted-foreground">Plutomis has none of your connections yet, so it cannot see who you know here.</p>
          <Button asChild size="sm" variant="outline" className="mt-3"><Link to="/lists">Import connections</Link></Button>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed p-4 text-sm" data-testid="intro-empty-routes">
          <p className="font-medium">No route found yet</p>
          <p className="mt-1 text-muted-foreground">None of your imported connections is a portfolio founder or a colleague of this fund, and you are not connected to {investorName}.</p>
        </div>
      )}

      {path.shared_connections && !path.lead.connected && (
        <p className="mt-3 text-xs text-muted-foreground">
          LinkedIn counted {path.shared_connections.count} shared connection{path.shared_connections.count === 1 ? "" : "s"} when this lead was added{path.shared_connections.as_of ? ` on ${formatDay(path.shared_connections.as_of)}` : ""}.
          {path.shared_connections.stale && " That may be out of date."}
        </p>
      )}

      {path.portfolio.available && notConnected.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-medium">{notConnected.length} portfolio founder{notConnected.length === 1 ? "" : "s"} you are not connected to yet</summary>
          <ul className="mt-2 space-y-1">
            {founders.items.map((f, i) => (
              <li key={`${f.company}:${f.name}:${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>{f.name}, {f.company} ({f.year})</span>
                {safeLinkedInUrl(f.linkedin_url) && <a href={safeLinkedInUrl(f.linkedin_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">LinkedIn</a>}
              </li>
            ))}
          </ul>
          {founders.hasMore && <InfiniteListFooter compact loaded={founders.items.length} total={founders.total} hasMore onLoadMore={founders.loadMore} noun="founders" />}
        </details>
      )}

      {canWrite && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button type="button" onClick={() => setDraftOpen(true)} disabled={connectors.length === 0} className="w-full sm:w-auto"><Sparkles /> Draft intro with Xupy</Button>
          <Button type="button" variant="outline" onClick={() => addTemplates.mutate()} disabled={addTemplates.isPending} className="w-full sm:w-auto"><Library /> Add warm-intro template to Message library</Button>
        </div>
      )}
      {canWrite && connectors.length === 0 && <p className="mt-2 text-xs text-muted-foreground">Drafts need a connected portfolio founder or colleague of this fund to ask.</p>}

      <p className="mt-4 border-t pt-3 text-xs text-muted-foreground">
        Based on {path.connections.count} LinkedIn connection{path.connections.count === 1 ? "" : "s"} imported into Plutomis{path.connections.latest_added_at ? `, the latest added ${formatDay(path.connections.latest_added_at)}` : ""}. New connections show up after you import them again. LinkedIn does not share the names of shared connections with Plutomis.
      </p>

      {draftOpen && <IntroDraftDialog open={draftOpen} onOpenChange={setDraftOpen} leadId={path.lead.id} investorName={investorName} connectors={connectors} />}
    </>
  );
}

/**
 * The "Intro path" card of an investor's record. Renders nothing for anyone who is not an investor.
 * Pass the person (the CRM record) or, when there is only a saved lead (the Raise pipeline), the lead.
 * Part of the Funding suite: a workspace without it never asks and never sees the card.
 */
export function IntroPathCard({ personId, leadId, canWrite }: { personId?: string; leadId?: string; canWrite: boolean }) {
  const { workspaceId } = useWorkspace();
  const key = personId ?? (leadId ? `lead:${leadId}` : "");
  const { enabled: funding } = useFundingSuite();
  const q = useQuery({
    queryKey: queryKeys.fundraisingIntro.path(workspaceId, key),
    queryFn: ({ signal }) => (personId ? fundraisingIntroApi.personPath(personId, signal) : fundraisingIntroApi.leadPath(leadId as string, signal)),
    enabled: !!workspaceId && !!key && funding,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });

  // no person or lead to ask about, or no Funding suite: nothing
  if (!key || !funding) return null;
  // loading: nothing (most people are not investors, so no card should flash); not an investor or an old API without the route: nothing
  if (q.isLoading) return null;
  if (q.isError && q.error instanceof ApiError && q.error.status === 404) return null;
  if (q.isSuccess && !q.data.investor) return null;

  return (
    <Card data-testid="intro-path-card">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><RouteIcon className="size-4" aria-hidden /> Intro path</CardTitle>
      </CardHeader>
      <CardContent>
        {q.isError ? (
          <div role="alert" className="text-sm">
            <p className="text-destructive">Could not load the intro path.</p>
            <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => q.refetch()}>Try again</Button>
          </div>
        ) : q.data && q.data.investor ? (
          <Body path={q.data} canWrite={canWrite} workspaceId={workspaceId} />
        ) : null}
      </CardContent>
    </Card>
  );
}
