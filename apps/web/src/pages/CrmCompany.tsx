"use client";

import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Building2, ExternalLink, Globe, Plus } from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { MemberPicker } from "@/components/members/MemberPicker";
import { PropertiesPanel } from "@/components/crm/PropertiesPanel";
import { TagChip } from "@/components/crm/TagChip";
import { TagPicker } from "@/components/crm/TagPicker";
import { IDENTIFIER_LABELS, formatMoney, initials, timeAgo } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type CompanyDetail, type PropertyValue } from "@/lib/api/crm-api";
import { ApiError } from "@/lib/api/http";
import { queryKeys } from "@/lib/query";
import { useWorkspaceRole } from "@/hooks/useCrm";

export default function CrmCompanyPage() {
  const { id = "" } = useParams();
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { canWrite } = useWorkspaceRole();

  const company = useQuery({
    queryKey: queryKeys.crm.company(workspaceId, id),
    queryFn: ({ signal }) => crmApi.getCompany(id, signal),
    enabled: !!workspaceId && !!id,
  });

  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => crmApi.updateCompany(id, patch),
    onSuccess: (c: CompanyDetail) => {
      qc.setQueryData(queryKeys.crm.company(workspaceId, id), c);
      qc.invalidateQueries({ queryKey: ["crm", workspaceId, "companies"] });
    },
    onError: (e: Error) => {
      toast.error("Could not save the change", { description: e.message });
      qc.invalidateQueries({ queryKey: queryKeys.crm.company(workspaceId, id) });
    },
  });

  if (company.isLoading) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6" aria-busy="true">
        <Skeleton className="h-4 w-48" />
        <div className="flex items-center gap-4"><Skeleton className="size-16 rounded-xl" /><Skeleton className="h-7 w-56" /></div>
        <div className="grid gap-6 lg:grid-cols-[22rem_1fr]"><Skeleton className="h-80 w-full rounded-xl" /><Skeleton className="h-80 w-full rounded-xl" /></div>
      </div>
    );
  }
  if (company.isError || !company.data) {
    const notFound = company.error instanceof ApiError && company.error.status === 404;
    return (
      <div className="mx-auto w-full max-w-6xl">
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">{notFound ? <Building2 /> : <AlertCircle />}</EmptyMedia>
            <EmptyTitle>{notFound ? "This company was not found" : "Could not load this company"}</EmptyTitle>
            <EmptyDescription>{notFound ? "It may be hidden, or the link is wrong." : (company.error as Error)?.message}</EmptyDescription>
          </EmptyHeader>
          <div className="flex gap-2">
            {!notFound && <Button variant="outline" onClick={() => company.refetch()}>Retry</Button>}
            <Button asChild variant={notFound ? "default" : "outline"}><Link to="/crm/companies">Back to companies</Link></Button>
          </div>
        </Empty>
      </div>
    );
  }

  const c = company.data;
  const tagIds = c.tags.map((t) => t.id);
  const site = c.website ?? (c.domain ? `https://${c.domain}` : null);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem><BreadcrumbLink asChild><Link to="/crm/companies">CRM</Link></BreadcrumbLink></BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem><BreadcrumbLink asChild><Link to="/crm/companies">Companies</Link></BreadcrumbLink></BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem><BreadcrumbPage>{c.name || "Unnamed"}</BreadcrumbPage></BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          <Avatar className="size-16 rounded-xl">
            {c.logo_url && <AvatarImage src={c.logo_url} alt="" />}
            <AvatarFallback className="rounded-xl text-lg">{initials(c.name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 space-y-1">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{c.name || "Unnamed"}</h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              {c.domain && <span className="inline-flex items-center gap-1"><Globe className="size-3.5" />{c.domain}</span>}
              {c.industry && <span>{c.industry}</span>}
              {c.size && <span>{c.size} employees</span>}
              {c.hidden && <Badge variant="outline">Hidden from members</Badge>}
            </div>
          </div>
        </div>
        {site && /^https?:\/\//i.test(site) && (
          <Button asChild variant="outline"><a href={site} target="_blank" rel="noopener noreferrer"><ExternalLink /> Website</a></Button>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Details</CardTitle></CardHeader>
            <CardContent className="space-y-5">
              <div className="grid grid-cols-[8rem_1fr] items-center gap-3">
                <span className="text-sm text-muted-foreground">Owner</span>
                <MemberPicker value={c.owner_user_id ? [c.owner_user_id] : []} onChange={(ids) => save.mutate({ owner_user_id: ids[0] ?? null })} placeholder="Unassigned" disabled={!canWrite} className="h-8 text-sm" />
              </div>
              <div className="grid grid-cols-[8rem_1fr] items-start gap-3">
                <span className="pt-1 text-sm text-muted-foreground">Tags</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {c.tags.map((t) => <TagChip key={t.id} tag={t} onRemove={canWrite ? () => save.mutate({ tag_ids: tagIds.filter((x) => x !== t.id) }) : undefined} />)}
                  {canWrite && (
                    <TagPicker value={tagIds} onChange={(ids) => save.mutate({ tag_ids: ids })}>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs"><Plus className="size-3" /> {c.tags.length ? "Edit" : "Add tag"}</Button>
                    </TagPicker>
                  )}
                </div>
              </div>
              <PropertiesPanel objectType="company" values={c.properties} readOnly={!canWrite} onChange={(defId: string, v: PropertyValue) => save.mutate({ properties: { [defId]: v } })} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Identifiers</CardTitle></CardHeader>
            <CardContent>
              {c.identifiers.length === 0 ? <p className="text-sm text-muted-foreground">No identifiers recorded.</p> : (
                <dl className="space-y-2">
                  {c.identifiers.map((i) => (
                    <div key={`${i.kind}:${i.value}`} className="grid grid-cols-[8rem_1fr] gap-3 text-sm">
                      <dt className="text-muted-foreground">{IDENTIFIER_LABELS[i.kind] ?? i.kind}</dt>
                      <dd className="min-w-0 break-all">{i.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">People at {c.name}</CardTitle></CardHeader>
            <CardContent>
              {c.people.length === 0 ? <p className="text-sm text-muted-foreground">No people are linked to this company yet.</p> : (
                <ul className="divide-y">
                  {c.people.map((p) => (
                    <li key={p.id}>
                      <Link to={`/crm/people/${p.id}`} className="flex items-center gap-3 py-2.5 hover:bg-muted/40">
                        <Avatar className="size-8">{p.avatar_url && <AvatarImage src={p.avatar_url} alt="" loading="lazy" />}<AvatarFallback className="text-xs">{initials(p.full_name)}</AvatarFallback></Avatar>
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{p.full_name}</span><span className="block truncate text-xs text-muted-foreground">{p.headline ?? p.primary_email ?? ""}</span></span>
                        <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(p.last_interaction_at)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Deals</CardTitle></CardHeader>
            <CardContent>
              {c.deals.length === 0 ? <p className="text-sm text-muted-foreground">No deals for this company.</p> : (
                <ul className="divide-y">
                  {c.deals.map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                      <div className="min-w-0"><p className="truncate text-sm font-medium">{d.title}</p><p className="text-xs text-muted-foreground">{d.stage_name ?? d.status}</p></div>
                      <span className="shrink-0 text-sm tabular-nums">{formatMoney(d.value, d.currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
