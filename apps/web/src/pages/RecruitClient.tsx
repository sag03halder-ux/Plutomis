"use client";

/**
 * Recruit > a client (agency mode): fee terms and guarantee, contacts, the jobs for this client, its placements and fees, the owner. Edit, change the
 * owner (the owner or an admin), delete (the jobs stay, without a client).
 */
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { BriefcaseBusiness, ExternalLink, Mail, MoreHorizontal, Pencil, Phone, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog, EmptyState, KeyValueList, PageContainer, PageHeader, SectionCard, StatusBadge } from "@/components/ds";
import { formatDay, timeAgo } from "@/components/crm/crm-format";
import { RowsSkeleton } from "@/components/recruit/RecruitBits";
import { AgencyError, OwnerNotice } from "@/components/recruit/agency/AgencyBits";
import { ClientFormDialog } from "@/components/recruit/agency/ClientForm";
import { useClient, useDeleteClient, useMemberNames, usePlacements, useSaveClient } from "@/components/recruit/agency/agency-hooks";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { recruitApi } from "@/lib/api/recruit-api";
import { JOB_STATUS_LABEL, JOB_STATUS_TONE } from "@/lib/recruit";
import { CLIENT_STATUS_LABEL, CLIENT_STATUS_TONE, INVOICE_LABEL, INVOICE_TONE, amountText, feeTermsText } from "@/lib/recruit-agency";

export default function RecruitClient() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();
  const { canWrite, isAdmin } = useWorkspaceRole();
  const { me, nameOf } = useMemberNames();
  const client = useClient(id);
  const jobs = useQuery({ queryKey: ["recruit", workspaceId, "jobs", "client", id], queryFn: ({ signal }) => recruitApi.jobs(undefined, signal, id), enabled: !!workspaceId && !!id, retry: false });
  const placements = usePlacements({ client_id: id });
  const save = useSaveClient();
  const del = useDeleteClient();
  const [edit, setEdit] = useState(false);
  const [confirm, setConfirm] = useState(false);

  if (client.isError) return <PageContainer><AgencyError error={client.error} what="this client" onRetry={() => client.refetch()} /><Link to="/recruit/clients" className="text-sm underline underline-offset-2">Back to clients</Link></PageContainer>;
  if (client.isLoading || !client.data) return <PageContainer><Skeleton className="h-8 w-1/3" /><RowsSkeleton label="Loading the client" count={3} /></PageContainer>;
  const c = client.data;
  const canOwn = isAdmin || !c.owner_id || c.owner_id === me;

  return (
    <PageContainer width="wide">
      <PageHeader
        title={c.name}
        documentTitle={c.name}
        breadcrumb={[{ label: "Clients", to: "/recruit/clients" }, { label: c.name }]}
        status={<StatusBadge tone={CLIENT_STATUS_TONE[c.status]}>{CLIENT_STATUS_LABEL[c.status]}</StatusBadge>}
        description={[feeTermsText(c.fee), c.guarantee_days ? `${c.guarantee_days} day guarantee` : null].filter(Boolean).join(" · ")}
        actions={
          canWrite ? (
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" className="max-sm:h-11"><Link to={`/recruit/jobs/new?client=${c.id}`}><Plus aria-hidden /> New job</Link></Button>
              <Button variant="outline" onClick={() => setEdit(true)} className="max-sm:h-11"><Pencil aria-hidden /> Edit</Button>
              {canOwn && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More client actions" className="max-sm:size-11"><MoreHorizontal aria-hidden /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end"><DropdownMenuItem className="text-danger-fg" onSelect={() => setConfirm(true)}><Trash2 aria-hidden /> Delete client</DropdownMenuItem></DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          ) : null
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <SectionCard title="Jobs" description="Every job for this client. Each one has its own pipeline and shortlists." flush>
            {jobs.isLoading ? <div className="p-4"><RowsSkeleton label="Loading jobs" count={2} /></div> : !jobs.data?.length ? (
              <EmptyState icon={BriefcaseBusiness} title="No jobs yet" description="Open a job for this client, or pick this client in an existing job's details." action={canWrite ? { label: "New job", href: `/recruit/jobs/new?client=${c.id}` } : undefined} className="py-10" />
            ) : (
              <ul className="divide-y">
                {jobs.data.map((j) => (
                  <li key={j.id}>
                    <Link to={`/recruit/jobs/${j.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                      <span className="min-w-0 break-words font-medium">{j.title}</span>
                      <span className="flex items-center gap-3 text-xs text-muted-foreground">
                        <span className="tabular-nums">{j.total} candidates</span>
                        {(j.counts.submitted ?? 0) > 0 && <span className="tabular-nums">{j.counts.submitted} with the client</span>}
                        <StatusBadge tone={JOB_STATUS_TONE[j.status]}>{JOB_STATUS_LABEL[j.status]}</StatusBadge>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
          <SectionCard title="Placements" description="People placed with this client and the fees." flush>
            {placements.isLoading ? <div className="p-4"><RowsSkeleton label="Loading placements" count={2} /></div> : !placements.data?.length ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">No placements yet. Moving a candidate to Placed records one.</p>
            ) : (
              <ul className="divide-y">
                {placements.data.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                    <span className="min-w-0"><span className="font-medium">{p.candidate_name ?? "Candidate"}</span><span className="text-muted-foreground"> · {p.job_title ?? "Job"} · starts {formatDay(p.start_date)}</span></span>
                    <span className="flex items-center gap-2"><span className="font-medium tabular-nums">{amountText(p.fee_amount, p.currency)}</span><StatusBadge tone={INVOICE_TONE[p.invoice_status]}>{INVOICE_LABEL[p.invoice_status]}</StatusBadge></span>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
        <div className="min-w-0 space-y-6">
          <SectionCard title="Owner">
            {c.owner_id !== me && <p className="text-sm">{nameOf(c.owner_id)}{c.last_touched_at ? <span className="text-muted-foreground"> · last touched {timeAgo(c.last_touched_at)}{c.last_touched_by ? ` by ${nameOf(c.last_touched_by)}` : ""}</span> : null}</p>}
            <div className={c.owner_id !== me ? "mt-3" : undefined}>
              <OwnerNotice what="this client" ownerId={c.owner_id} touchedAt={c.last_touched_at} canReassign={canWrite && canOwn} busy={save.isPending} onReassign={(to) => save.mutate({ id: c.id, body: { owner_id: to } })} />
            </div>
          </SectionCard>
          <SectionCard title="Details">
            <KeyValueList
              items={[
                { label: "Website", value: c.website ? <a href={/^https?:\/\//i.test(c.website) ? c.website : `https://${c.website}`} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline underline-offset-2">{c.domain ?? c.website}<ExternalLink className="size-3" aria-hidden /></a> : null },
                { label: "Fee", value: feeTermsText(c.fee) },
                { label: "Guarantee", value: c.guarantee_days ? `${c.guarantee_days} days` : null },
                { label: "Added", value: formatDay(c.created_at) },
              ]}
            />
            {c.notes && <p className="mt-4 whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 text-sm">{c.notes}</p>}
          </SectionCard>
          <SectionCard title="Contacts">
            {!c.contacts.length ? <p className="text-sm text-muted-foreground">No contacts yet.</p> : (
              <ul className="space-y-3">
                {c.contacts.map((p, i) => (
                  <li key={i} className="text-sm">
                    <p className="font-medium">{p.name}{p.title && <span className="font-normal text-muted-foreground">, {p.title}</span>}</p>
                    <p className="flex flex-wrap gap-x-3 text-muted-foreground">
                      {p.email && <a href={`mailto:${p.email}`} className="inline-flex items-center gap-1 hover:underline"><Mail className="size-3" aria-hidden />{p.email}</a>}
                      {p.phone && <a href={`tel:${p.phone}`} className="inline-flex items-center gap-1 hover:underline"><Phone className="size-3" aria-hidden />{p.phone}</a>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      </div>
      <ClientFormDialog open={edit} onOpenChange={setEdit} client={c} />
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete ${c.name}?`}
        description="Its jobs stay, without a client. Placements keep the client's name for your revenue view."
        confirmLabel="Delete client"
        destructive
        onConfirm={() => del.mutateAsync(c.id).then(() => navigate("/recruit/clients"))}
      />
    </PageContainer>
  );
}
