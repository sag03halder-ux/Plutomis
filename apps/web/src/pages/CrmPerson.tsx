"use client";

import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ExternalLink, GitMerge, Mail, MapPin, UserX } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import StatusPill from "@/components/leads/StatusPill";
import { useLeadRecord } from "@/components/leads/lead-detail-parts";
import { MergeDialog } from "@/components/crm/MergeDialog";
import { IntroPathCard } from "@/components/crm/IntroPathCard";
import { PersonRecordSections } from "@/components/crm/PersonRecordSections";
import { MODAL_SECTIONS, assembleLeadBlocks, leadActionsFor, visibleSections } from "@/components/crm/lead-modal-model";
import { PageContainer, usePageTitle } from "@/components/ds";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { TagChip } from "@/components/crm/TagChip";
import { formatDay, initials, linkedinProfileUrl } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi } from "@/lib/api/crm-api";
import { SCORE_MAX, resolveGrade } from "@/lib/lead-score";
import { queryKeys } from "@/lib/query";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { ApiError } from "@/lib/api/http";

/**
 * The full record of a person. It shows the same sections as the drawer in CRM People (Outreach with messages, activity, score, tasks and
 * notes per lead; Meetings and notes; Email; CRM details, deals and the activity timeline; Profile; Actions), because both render
 * components/crm/PersonRecordSections. Before, this page was a second, smaller implementation that had no messages, score, tasks,
 * lead notes, profile details or actions at all.
 */

export default function CrmPersonPage() {
  const { id = "" } = useParams();
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const { data: members = [] } = useWorkspaceMembers();
  const { role, isAdmin, canWrite } = useWorkspaceRole();
  const [mergeOpen, setMergeOpen] = useState(false);

  const person = useQuery({
    queryKey: queryKeys.crm.person(workspaceId, id),
    queryFn: ({ signal }) => crmApi.getPerson(id, signal),
    enabled: !!workspaceId && !!id,
  });

  // A merged id keeps resolving: the API answers with the person it was merged into.
  useEffect(() => {
    if (person.data?.redirected_from && person.data.id !== id) navigate(`/crm/people/${person.data.id}`, { replace: true });
  }, [person.data, id, navigate]);

  // The first lead's full record (score, messages, notes) loads here so the header can show the score; the sections reuse it.
  const blocks = useMemo(() => (person.data ? assembleLeadBlocks(person.data) : []), [person.data]);
  const primary = useLeadRecord(blocks[0]?.lead ?? null);
  const sectionIds = person.data ? visibleSections(person.data, leadActionsFor(role, canWrite).ignore) : [];
  usePageTitle(person.data?.full_name ?? "Person");

  if (person.isLoading) return <PersonSkeleton />;
  if (person.isError || !person.data) {
    const notFound = person.error instanceof ApiError && person.error.status === 404;
    return (
      <PageContainer width="wide">
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">{notFound ? <UserX /> : <AlertCircle />}</EmptyMedia>
            <EmptyTitle>{notFound ? "This person was not found" : "Could not load this person"}</EmptyTitle>
            <EmptyDescription>{notFound ? "It may have been merged or hidden, or the link is wrong." : (person.error as Error)?.message}</EmptyDescription>
          </EmptyHeader>
          <div className="flex gap-2">
            {!notFound && <Button variant="outline" onClick={() => person.refetch()}>Retry</Button>}
            <Button asChild variant={notFound ? "default" : "outline"}><Link to="/crm/people">Back to people</Link></Button>
          </div>
        </Empty>
      </PageContainer>
    );
  }

  const p = person.data;
  const linkedin = linkedinProfileUrl(p);
  const owner = members.find((m) => m.user_id === p.owner_user_id);
  const shownScore = primary.score?.total_score ?? blocks[0]?.score;

  return (
    <PageContainer width="wide">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem><BreadcrumbLink asChild><Link to="/crm/people">CRM</Link></BreadcrumbLink></BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem><BreadcrumbLink asChild><Link to="/crm/people">People</Link></BreadcrumbLink></BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem><BreadcrumbPage>{p.full_name || "Unnamed"}</BreadcrumbPage></BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          <Avatar className="size-16">
            {p.avatar_url && <AvatarImage src={p.avatar_url} alt="" />}
            <AvatarFallback className="text-lg">{initials(p.full_name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 space-y-1">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{p.full_name || "Unnamed"}</h1>
            {p.headline && <p className="text-sm text-muted-foreground">{p.headline}</p>}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              {(p.company_detail || p.company_name) && (
                <span>
                  {p.company_detail ? <Link to={`/crm/companies/${p.company_detail.id}`} className="font-medium text-foreground hover:underline">{p.company_detail.name}</Link> : p.company_name}
                </span>
              )}
              {p.location && <span className="inline-flex items-center gap-1"><MapPin className="size-3.5" />{p.location}</span>}
              {p.primary_email && <span className="inline-flex items-center gap-1"><Mail className="size-3.5" />{p.primary_email}</span>}
              {p.hidden && <Badge variant="outline">Hidden from members</Badge>}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-sm">
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                Owner
                {owner ? <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><MemberAvatar member={owner} className="size-5" />{owner.name}</span> : <span>Unassigned</span>}
              </span>
              {p.tags.map((t) => <TagChip key={t.id} tag={t} />)}
              {p.outreach && <StatusPill status={p.outreach.status} />}
              {typeof shownScore === "number" && (
                <Badge variant="outline" className="text-xs">Score {Math.round(shownScore)}/{SCORE_MAX} · {resolveGrade(primary.score?.score_grade ?? blocks[0]?.grade, Number(shownScore)).label}</Badge>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {linkedin && (
            <Button asChild variant="outline"><a href={linkedin} target="_blank" rel="noopener noreferrer"><ExternalLink /> LinkedIn</a></Button>
          )}
          {isAdmin && (
            <Button variant="outline" onClick={() => setMergeOpen(true)}><GitMerge /> Merge duplicate</Button>
          )}
        </div>
      </div>

      <nav aria-label="Sections" className="-mb-2 flex gap-1 overflow-x-auto border-b pb-2">
        {sectionIds.map((id) => (
          <button key={id} type="button" onClick={() => document.getElementById(`lead-modal-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })} className="shrink-0 rounded-full px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {MODAL_SECTIONS.find((s) => s.id === id)?.label}
          </button>
        ))}
      </nav>

      {/* The same sections as the drawer in CRM People (one shared component), then what only this page has */}
      <div className="space-y-8" data-testid="person-record">
        <PersonRecordSections
          row={p}
          person={person}
          header={{ name: p.full_name || "Unnamed" }}
          role={role}
          canWrite={canWrite}
          primary={primary}
          extra={
            <>
              {/* Investors only (the card renders nothing for anyone else): the shortest warm path to them */}
              <IntroPathCard personId={p.id} canWrite={canWrite} />
            </>
          }
        />
      </div>

      {isAdmin && <MergeDialog person={p} open={mergeOpen} onOpenChange={setMergeOpen} />}
      {p.first_interaction_at && <p className="text-xs text-muted-foreground">First interaction {formatDay(p.first_interaction_at)}. Source: {p.source}.</p>}
    </PageContainer>
  );
}

function PersonSkeleton() {
  return (
    <PageContainer width="wide">
      <Skeleton className="h-4 w-48" />
      <div className="flex items-center gap-4"><Skeleton className="size-16 rounded-full" /><div className="space-y-2"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-72" /></div></div>
      <div className="grid gap-6 lg:grid-cols-[22rem_1fr]"><Skeleton className="h-96 w-full rounded-xl" /><Skeleton className="h-96 w-full rounded-xl" /></div>
    </PageContainer>
  );
}
