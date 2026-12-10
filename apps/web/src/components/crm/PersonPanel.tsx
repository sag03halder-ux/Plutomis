"use client";

/**
 * The person panel of All people: a quick look at one person from the table, without leaving it. It shows who they are, the details a
 * team fills in (editable, saved the same way as on the record page), the campaigns they are in and their latest activity.
 * "Open record" goes to the full page. The arrows step through the people the table has loaded.
 */

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { AlertCircle, ChevronLeft, ChevronRight, ExternalLink, Mail, MapPin } from "lucide-react";
import { Link } from "react-router-dom";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { PersonDetailsFields, SaveIndicator, usePersonSave } from "@/components/crm/PersonDetailsFields";
import { Timeline } from "@/components/crm/Timeline";
import { initials, linkedinProfileUrl } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi } from "@/lib/api/crm-api";
import { statusColor, statusLabel } from "@/lib/lead-status";
import { queryKeys } from "@/lib/query";
import { usePropertyDefinitions, useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { cn } from "@/lib/utils";

interface Props {
  personId: string | null;
  /** Where this person sits among the people the table has loaded, for the previous and next arrows. */
  position?: { index: number; count: number };
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}

export function PersonPanel({ personId, position, onPrev, onNext, onClose }: Props) {
  return (
    <Sheet open={!!personId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg" aria-describedby={undefined}>
        {personId && <PanelBody key={personId} personId={personId} position={position} onPrev={onPrev} onNext={onNext} />}
      </SheetContent>
    </Sheet>
  );
}

function PanelBody({ personId, position, onPrev, onNext }: { personId: string; position?: Props["position"]; onPrev?: () => void; onNext?: () => void }) {
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const { data: members = [] } = useWorkspaceMembers();
  const { data: defs = [] } = usePropertyDefinitions("person");
  const save = usePersonSave(personId);

  const person = useQuery({
    queryKey: queryKeys.crm.person(workspaceId, personId),
    queryFn: ({ signal }) => crmApi.getPerson(personId, signal),
    enabled: !!workspaceId,
  });
  const timeline = useInfiniteQuery({
    queryKey: queryKeys.crm.timeline(workspaceId, personId),
    queryFn: ({ pageParam, signal }) => crmApi.timeline(personId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_before,
    enabled: !!workspaceId && person.isSuccess,
  });
  const events = timeline.data?.pages.flatMap((p) => p.items) ?? [];
  const memberName = (uid: string) => members.find((m) => m.user_id === uid)?.name ?? "Member";
  const p = person.data;
  const linkedin = p ? linkedinProfileUrl(p) : null;

  return (
    <>
      <SheetHeader className="space-y-3 border-b p-4 pr-12 text-left">
        {p ? (
          <div className="flex min-w-0 items-start gap-3">
            <Avatar className="size-12">
              {p.avatar_url && <AvatarImage src={p.avatar_url} alt="" />}
              <AvatarFallback>{initials(p.full_name)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0 space-y-1">
              <SheetTitle className="truncate text-lg">{p.full_name || "Unnamed"}</SheetTitle>
              <SheetDescription className="line-clamp-2">{p.headline ?? "No headline"}</SheetDescription>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {(p.company_detail || p.company_name) && <span className="font-medium text-foreground">{p.company_detail?.name ?? p.company_name}</span>}
                {p.location && <span className="inline-flex items-center gap-1"><MapPin className="size-3" aria-hidden />{p.location}</span>}
                {p.primary_email && <span className="inline-flex min-w-0 items-center gap-1"><Mail className="size-3 shrink-0" aria-hidden /><span className="truncate">{p.primary_email}</span></span>}
                {p.hidden && <Badge variant="outline">Hidden from members</Badge>}
              </div>
            </div>
          </div>
        ) : (
          <>
            <SheetTitle className="sr-only">Person</SheetTitle>
            {person.isLoading ? <div className="flex items-center gap-3" aria-busy="true"><Skeleton className="size-12 rounded-full" /><div className="space-y-2"><Skeleton className="h-5 w-40" /><Skeleton className="h-3 w-56" /></div></div> : null}
          </>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm" disabled={!p}>
            <Link to={`/crm/people/${personId}`}><ExternalLink /> Open record</Link>
          </Button>
          {linkedin && (
            <Button asChild size="sm" variant="outline"><a href={linkedin} target="_blank" rel="noopener noreferrer">LinkedIn</a></Button>
          )}
          {position && position.count > 1 && (
            <div className="ml-auto flex items-center gap-1">
              <span className="mr-1 text-xs tabular-nums text-muted-foreground" aria-live="polite">{position.index + 1} of {position.count.toLocaleString()}</span>
              <Button variant="outline" size="icon" className="size-8" onClick={onPrev} disabled={!onPrev} aria-label="Previous person"><ChevronLeft /></Button>
              <Button variant="outline" size="icon" className="size-8" onClick={onNext} disabled={!onNext} aria-label="Next person"><ChevronRight /></Button>
            </div>
          )}
        </div>
      </SheetHeader>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        {person.isError && (
          <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> {(person.error as Error)?.message || "Could not load this person."}</span>
            <Button variant="outline" size="sm" onClick={() => person.refetch()}>Retry</Button>
          </div>
        )}
        {person.isLoading && <div className="space-y-3" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>}
        {p && (
          <>
            <section aria-labelledby="pp-details" className="space-y-3">
              <div className="flex items-center justify-between"><h3 id="pp-details" className="text-sm font-semibold">Details</h3><SaveIndicator pending={save.isPending} saved={false} /></div>
              <PersonDetailsFields person={p} canWrite={canWrite} onSave={(patch) => save.mutate(patch)} />
            </section>

            <section aria-labelledby="pp-campaigns" className="space-y-2">
              <h3 id="pp-campaigns" className="text-sm font-semibold">In campaigns</h3>
              {p.leads.length === 0 ? (
                <p className="text-sm text-muted-foreground">Not in any campaign yet.</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {p.leads.map((l) => (
                    <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{l.campaign_name ?? "No campaign"}</p>
                        <p className="truncate text-xs text-muted-foreground">{l.sheet_name ?? "List"}</p>
                      </div>
                      <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", statusColor(l.status))}>{statusLabel(l.status)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="pp-activity" className="space-y-2">
              <h3 id="pp-activity" className="text-sm font-semibold">Activity</h3>
              {timeline.isLoading ? (
                <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}</div>
              ) : timeline.isError ? (
                <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
                  <span>Could not load the activity.</span>
                  <Button variant="outline" size="sm" onClick={() => timeline.refetch()}>Retry</Button>
                </div>
              ) : (
                <Timeline events={events} defs={defs} memberName={memberName} hasMore={!!timeline.hasNextPage} loadingMore={timeline.isFetchingNextPage} onLoadMore={() => timeline.fetchNextPage()} />
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
