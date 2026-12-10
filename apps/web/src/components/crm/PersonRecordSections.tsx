"use client";

/**
 * The sections of a person's record, shared by the lead modal (Outreach view) and the full-record page (/crm/people/:id), so the two
 * can never drift apart again. Order: Outreach (one block per lead), Meetings and notes, Email, CRM, Profile, Actions.
 * Every section that loads its own data shows its own loading, error (with Retry) and empty state; none renders a silent blank.
 */

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useInfiniteQuery, useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { AlertCircle, ChevronDown, ChevronUp, EyeOff, Eye, Loader2, Mail, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import StatusPill from "@/components/leads/StatusPill";
import { LeadConversation, LeadFacts, LeadNotes, LeadOutreachFacts, LeadProfileDetails, LeadScoreDetails, LeadTimeline, SectionLabel, useLeadRecord } from "@/components/leads/lead-detail-parts";
import { QualifiedMark } from "@/components/funnel/QualifiedMark";
import { LeadMeetings } from "@/components/calendar/LeadMeetings";
import { MeetingsAndNotes } from "@/components/meeting-notes/MeetingsAndNotes";
import { LinkedTasks } from "@/components/tasks/LinkedTasks";
import { PersonDetailsFields, SaveIndicator, usePersonSave } from "@/components/crm/PersonDetailsFields";
import { Timeline } from "@/components/crm/Timeline";
import { IDENTIFIER_LABELS, formatDay, formatMoney, timeAgo } from "@/components/crm/crm-format";
import { assembleLeadBlocks, crmAccess, leadActionRequest, leadActionsFor, visibleSections, type LeadBlockModel, type ModalHeader } from "@/components/crm/lead-modal-model";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type PersonDetail, type PersonRow } from "@/lib/api/crm-api";
import { emailInboxApi, type EmailThreadRow } from "@/lib/api/email-inbox-api";
import { leadsApi } from "@/lib/api/leads-api";
import { SCORE_MAX } from "@/lib/lead-score";
import { relativeDays } from "@/lib/lead-status";
import { queryKeys } from "@/lib/query";
import { usePropertyDefinitions } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { cn } from "@/lib/utils";

export const SECTION_HEADING = "text-sm font-semibold tracking-tight";

// ---------------------------------------------------------------------------------------------------------------------
// Outreach

export type LeadRecord = ReturnType<typeof useLeadRecord>;

function DateCell({ label, at }: { label: string; at: string | null | undefined }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm" title={at ? new Date(at).toLocaleString() : undefined}>{at ? formatDay(at) : <span className="text-muted-foreground">-</span>}</dd>
    </div>
  );
}

export function OutreachBlock({ block, defaultOpen, record, readOnly }: { block: LeadBlockModel; defaultOpen: boolean; record?: LeadRecord; readOnly: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const at = (key: string) => block.dates.find((d) => d.key === key)?.at ?? null;
  return (
    <article className="rounded-xl border bg-card" aria-label={`Lead in ${block.title}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 p-4 pb-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{block.title}</p>
          {block.subtitle && <p className="truncate text-xs text-muted-foreground">Lead sheet: {block.subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={block.status} />
          {block.waitingDays !== null && <span className="text-xs text-orange-600 dark:text-orange-400">waiting {block.waitingDays} days</span>}
          {block.score !== null && <Badge variant="outline" className="text-xs">Score {Math.round(block.score)}/{SCORE_MAX}</Badge>}
        </div>
      </header>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 pb-4 sm:grid-cols-3 lg:grid-cols-6">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Messages sent</dt>
          <dd className="text-sm tabular-nums">{block.messagesSent}</dd>
        </div>
        <DateCell label="Added" at={at("added")} />
        <DateCell label="Request sent" at={at("sent")} />
        <DateCell label="Accepted" at={at("accepted")} />
        <DateCell label="Replied" at={at("replied")} />
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Last activity</dt>
          <dd className="truncate text-sm" title={block.lastActivity.label}>{block.lastActivity.at ? `${block.lastActivity.label} ${relativeDays(block.lastActivity.at)}` : block.lastActivity.label}</dd>
        </div>
      </dl>
      <div className="border-t px-4 py-3">
        <QualifiedMark leadId={block.id} canWrite={!readOnly} compact />
      </div>
      <div className="border-t">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          {open ? "Hide activity, messages and notes" : "Show activity, messages and notes"}
          {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </button>
        {open && (record ? <BlockTabs rec={record} readOnly={readOnly} /> : <OwnRecordTabs lead={block.lead} readOnly={readOnly} />)}
      </div>
    </article>
  );
}

function OwnRecordTabs({ lead, readOnly }: { lead: LeadBlockModel["lead"]; readOnly: boolean }) {
  const rec = useLeadRecord(lead);
  return <BlockTabs rec={rec} readOnly={readOnly} />;
}

function BlockTabs({ rec, readOnly }: { rec: LeadRecord; readOnly: boolean }) {
  const [tab, setTab] = useState("overview");
  const { lead, fullLoaded, loadError, campaign, sheetName, score, scoreError } = rec;
  if (!lead) return null;
  return (
    <div className="space-y-3 border-t p-4">
      {loadError && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{loadError}. Showing what the table already had.</p>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex w-full justify-start overflow-x-auto sm:w-fit">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
          <TabsTrigger value="messages">Messages</TabsTrigger>
          <TabsTrigger value="tasks">Tasks</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="space-y-5 pt-4">
          <LeadFacts lead={lead} campaign={campaign} sheetName={sheetName} showCampaign={false} />
          {score && <LeadScoreDetails score={score} />}
          {!score && scoreError && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">The score breakdown did not load: {scoreError}.</p>}
        </TabsContent>
        <TabsContent value="activity" className="space-y-5 pt-4">
          <LeadTimeline lead={lead} />
          <LeadOutreachFacts lead={lead} campaign={campaign} fullLoaded={fullLoaded} />
        </TabsContent>
        <TabsContent value="messages" className="pt-4">
          <LeadConversation lead={lead} active={tab === "messages"} />
        </TabsContent>
        <TabsContent value="tasks" className="pt-4">
          {/* tasks link to a lead (the tasks API has no "person" link type), so they sit with each lead */}
          <LinkedTasks entityType="lead" entityId={lead.id} entityLabel={lead.name} />
        </TabsContent>
        {/* kept mounted so notes typed but not yet saved survive a switch of tab */}
        <TabsContent value="notes" forceMount className="pt-4 data-[state=inactive]:hidden">
          <LeadNotes lead={lead} fullLoaded={fullLoaded} readOnly={readOnly} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// CRM

function CrmSection({ row, access, person }: { row: PersonRow; access: ReturnType<typeof crmAccess>; person: UseQueryResult<PersonDetail> }) {
  const { workspaceId } = useWorkspace();
  const { data: defs = [] } = usePropertyDefinitions("person");
  const { data: members = [] } = useWorkspaceMembers();
  const personId = row.unlinked ? null : row.id;
  const save = usePersonSave(personId ?? "");
  const [savedAt, setSavedAt] = useState(false);
  useEffect(() => {
    if (!savedAt) return;
    const t = setTimeout(() => setSavedAt(false), 2000);
    return () => clearTimeout(t);
  }, [savedAt]);

  const timeline = useInfiniteQuery({
    queryKey: queryKeys.crm.timeline(workspaceId, personId ?? ""),
    queryFn: ({ pageParam, signal }) => crmApi.timeline(personId as string, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_before,
    enabled: !!workspaceId && !!personId && person.isSuccess,
  });
  const events = useMemo(() => timeline.data?.pages.flatMap((p) => p.items) ?? [], [timeline.data]);
  const memberName = (id: string) => members.find((m) => m.user_id === id)?.name ?? "Member";

  const p = person.data;
  return (
    <section id="lead-modal-crm" aria-labelledby="lead-modal-crm-h" className="scroll-mt-2 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id="lead-modal-crm-h" className={SECTION_HEADING}>CRM</h3>
          <p className="text-xs text-muted-foreground">The details your team fills in. {access.kind === "editable" ? "Changes save as you make them." : ""}</p>
        </div>
        <SaveIndicator pending={save.isPending} saved={savedAt} />
      </div>

      {access.kind === "no_record" ? (
        <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground" data-testid="crm-no-record">{access.reason}</div>
      ) : person.isLoading ? (
        <div className="space-y-3" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
      ) : person.isError || !p ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> {(person.error as Error)?.message || "Could not load the CRM details."}</span>
          <Button variant="outline" size="sm" onClick={() => person.refetch()}>Retry</Button>
        </div>
      ) : (
        <>
          {access.kind === "read_only" && <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground" data-testid="crm-read-only">{access.reason}</p>}
          <div className="rounded-xl border bg-card p-4">
            <PersonDetailsFields person={p} canWrite={access.kind === "editable"} onSave={(patch) => save.mutate(patch, { onSuccess: () => setSavedAt(true) })} />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5 rounded-xl border bg-card p-4">
              <SectionLabel>Company</SectionLabel>
              {p.company_detail ? (
                <Link to={`/crm/companies/${p.company_detail.id}`} className="text-sm font-medium hover:underline">{p.company_detail.name}</Link>
              ) : (
                <p className="text-sm text-muted-foreground">{p.company_name ?? "No company yet"}</p>
              )}
              {p.company_detail?.domain && <p className="text-xs text-muted-foreground">{p.company_detail.domain}</p>}
            </div>
            <div className="rounded-xl border bg-card p-4">
              <SectionLabel>Deals</SectionLabel>
              {p.deals.length === 0 ? (
                <p className="text-sm text-muted-foreground">No deals linked.</p>
              ) : (
                <ul className="divide-y">
                  {p.deals.map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-3 py-1.5 first:pt-0 last:pb-0">
                      <div className="min-w-0"><p className="truncate text-sm font-medium">{d.title}</p><p className="text-xs text-muted-foreground">{d.stage_name ?? d.status}</p></div>
                      <span className="shrink-0 text-sm tabular-nums">{formatMoney(d.value, d.currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {timeline.isLoading ? (
            <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 w-full rounded-lg" />)}</div>
          ) : timeline.isError ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              <span className="flex items-center gap-2"><AlertCircle className="size-4" /> Could not load the timeline.</span>
              <Button variant="outline" size="sm" onClick={() => timeline.refetch()}>Retry</Button>
            </div>
          ) : (
            <Timeline events={events} defs={defs} memberName={memberName} hasMore={!!timeline.hasNextPage} loadingMore={timeline.isFetchingNextPage} onLoadMore={() => timeline.fetchNextPage()} />
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Profile

function ProfileSection({ row, person, primary }: { row: PersonRow; person: PersonDetail | null; primary: LeadRecord }) {
  const lead = primary.lead;
  const email = person?.primary_email ?? row.primary_email ?? lead?.email ?? null;
  const location = person?.location ?? row.location ?? lead?.location ?? null;
  const identifiers = person?.identifiers ?? [];
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Email</dt>
        <dd className="min-w-0 break-all">{email ?? <span className="text-muted-foreground">None yet</span>}</dd>
        <dt className="text-muted-foreground">Location</dt>
        <dd className="min-w-0">{location ?? <span className="text-muted-foreground">Unknown</span>}</dd>
        {person?.last_interaction_at && (<><dt className="text-muted-foreground">Last interaction</dt><dd>{timeAgo(person.last_interaction_at)}</dd></>)}
        {person?.first_interaction_at && (<><dt className="text-muted-foreground">First interaction</dt><dd>{formatDay(person.first_interaction_at)}{person.source ? `, source: ${person.source}` : ""}</dd></>)}
        {identifiers.map((i) => (
          <div key={`${i.kind}:${i.value}`} className="col-span-2 grid grid-cols-subgrid">
            <dt className="text-muted-foreground">{IDENTIFIER_LABELS[i.kind] ?? i.kind}</dt>
            <dd className="min-w-0 break-all">{i.value}</dd>
          </div>
        ))}
      </dl>
      {lead && (
        <>
          <LeadFacts lead={lead} campaign={null} sheetName={null} className="grid-cols-[8rem_1fr] gap-x-3" />
          <LeadProfileDetails lead={lead} fullLoaded={primary.fullLoaded} loadError={primary.loadError} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Actions

type Pending = { kind: "ignore" | "delete"; block: LeadBlockModel } | null;

function ActionsSection({ blocks, canDelete }: { blocks: LeadBlockModel[]; canDelete: boolean }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (action: "ignore" | "unignore" | "delete", b: LeadBlockModel) => {
    const body = leadActionRequest(action, b);
    if (!body) return;
    setBusy(`${action}:${b.id}`);
    const { data, error } = await leadsApi.bulkAction(body);
    setBusy(null);
    setPending(null);
    if (error) {
      toast.error(action === "delete" ? "Delete failed" : "Action failed", { description: error.message });
      return;
    }
    const n = data?.affected_count ?? 1;
    if (action === "delete") toast.success("Lead deleted");
    else if (action === "ignore") toast.success(n === 0 ? "Already ignored" : "Lead ignored", { description: "The campaign will skip it until you stop ignoring it." });
    else toast.success("Lead back in the campaign");
    qc.invalidateQueries({ queryKey: queryKeys.crm.all(workspaceId) });
  };

  return (
    <>
      <ul className="divide-y rounded-xl border bg-card">
        {blocks.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{b.title}</p>
              <p className="flex items-center gap-2 text-xs text-muted-foreground">{b.subtitle ? `Lead sheet: ${b.subtitle}` : "Lead"} <StatusPill status={b.status} /></p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {b.ignored ? (
                <Button variant="outline" size="sm" disabled={!b.sheetId || busy !== null} onClick={() => run("unignore", b)}>
                  {busy === `unignore:${b.id}` ? <Loader2 className="animate-spin" /> : <Eye />} Stop ignoring
                </Button>
              ) : (
                <Button variant="outline" size="sm" disabled={!b.sheetId || busy !== null} onClick={() => setPending({ kind: "ignore", block: b })}>
                  <EyeOff /> Ignore
                </Button>
              )}
              {canDelete && (
                <Button variant="outline" size="sm" className="text-red-600 hover:text-red-600 dark:text-red-400" disabled={!b.sheetId || busy !== null} onClick={() => setPending({ kind: "delete", block: b })}>
                  <Trash2 /> Delete lead
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      <AlertDialog open={!!pending} onOpenChange={(o) => !o && !busy && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.kind === "delete" ? "Delete this lead?" : "Ignore this lead?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.kind === "delete"
                ? `It is removed from the lead sheet${pending.block.sheetName ? ` "${pending.block.sheetName}"` : ""}, so every campaign that uses this sheet loses it. The person record stays. This can't be undone.`
                : `The campaign will skip this lead${pending?.block.title ? ` in "${pending.block.title}"` : ""} until you stop ignoring it. Its history stays.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!!busy}
              className={cn(pending?.kind === "delete" && "bg-red-600 hover:bg-red-700")}
              onClick={(e) => {
                e.preventDefault();
                if (pending) run(pending.kind, pending.block);
              }}
            >
              {busy ? <Loader2 className="animate-spin" /> : pending?.kind === "delete" ? <Trash2 /> : <EyeOff />}
              {pending?.kind === "delete" ? "Delete" : "Ignore"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}


// ---------------------------------------------------------------------------------------------------------------------
// Email

const EMAIL_LEAD_CAP = 10;

/** The email threads linked to the person, or to any of their leads, merged and newest first. The inbox decides which mailboxes the viewer may see. */
export function mergeEmailThreads(lists: Array<ReadonlyArray<EmailThreadRow> | undefined>): EmailThreadRow[] {
  const seen = new Map<string, EmailThreadRow>();
  for (const list of lists) for (const t of list ?? []) if (!seen.has(t.id)) seen.set(t.id, t);
  return [...seen.values()].sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at));
}

function EmailSection({ personId, leadIds }: { personId: string | null; leadIds: string[] }) {
  const { workspaceId } = useWorkspace();
  const targets = useMemo(
    () => [...(personId ? [{ person_id: personId }] : []), ...leadIds.slice(0, EMAIL_LEAD_CAP).map((id) => ({ lead_id: id }))],
    [personId, leadIds],
  );
  const results = useQueries({
    queries: targets.map((t) => {
      const params = { folder: "all" as const, limit: 20, ...t };
      return { queryKey: queryKeys.emailInbox.threads(workspaceId, params), queryFn: ({ signal }: { signal?: AbortSignal }) => emailInboxApi.threads(params, signal), enabled: !!workspaceId };
    }),
  });
  const loading = results.some((r) => r.isPending);
  const failed = results.find((r) => r.isError);
  const threads = mergeEmailThreads(results.map((r) => r.data?.threads));
  return (
    <section id="lead-modal-email" aria-labelledby="lead-modal-email-h" className="scroll-mt-2 space-y-3">
      <div>
        <h3 id="lead-modal-email-h" className={SECTION_HEADING}>Email</h3>
        <p className="text-xs text-muted-foreground">Email conversations linked to this person, from the mailboxes you can open.</p>
      </div>
      {loading && threads.length === 0 ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>
      ) : (
        <>
          {failed && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> {(failed.error as Error)?.message || "Could not load the email conversations."}</span>
              <Button variant="outline" size="sm" onClick={() => results.forEach((r) => r.isError && void r.refetch())}>Retry</Button>
            </div>
          )}
          {threads.length === 0 ? (
            !failed && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground" data-testid="email-empty">No email conversations with this person yet.</p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card" data-testid="email-threads">
              {threads.map((t) => (
                <li key={t.id}>
                  <Link to={`/inbox?channel=email&thread=${encodeURIComponent(t.id)}`} className="flex items-start gap-3 px-4 py-3 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <Mail className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{t.subject || "(no subject)"}</p>
                      {t.snippet && <p className="line-clamp-1 text-xs text-muted-foreground">{t.snippet}</p>}
                      <p className="mt-0.5 text-xs text-muted-foreground">{t.message_count} {t.message_count === 1 ? "message" : "messages"} · {t.account.email_address}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground">
                      <span title={new Date(t.last_message_at).toLocaleString()}>{timeAgo(t.last_message_at)}</span>
                      {t.needs_reply && <Badge variant="outline" className="text-[11px] font-normal">Needs reply</Badge>}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// All sections

interface RecordProps {
  /** The Outreach row (modal) or the person detail (page): both carry `outreach`. */
  row: PersonRow;
  person: UseQueryResult<PersonDetail>;
  header: Pick<ModalHeader, "name">;
  role: string | null;
  canWrite: boolean;
  /** The first lead's record, loaded by the caller (it also feeds the header score). */
  primary: LeadRecord;
  /** Rendered after Profile and before Actions, for what only one surface has (the page's introduction path). */
  extra?: React.ReactNode;
}

export function PersonRecordSections({ row, person, header, role, canWrite, primary, extra }: RecordProps) {
  const blocks = useMemo(() => assembleLeadBlocks(row), [row]);
  const actions = leadActionsFor(role, canWrite);
  const sections = visibleSections(row, actions.ignore);
  const access = crmAccess(row, canWrite);
  const personId = row.unlinked ? null : row.id;
  const leadIds = useMemo(() => blocks.map((b) => b.id), [blocks]);
  return (
    <>
      {sections.includes("outreach") && (
        <section id="lead-modal-outreach" aria-labelledby="lead-modal-outreach-h" className="scroll-mt-2 space-y-3">
          <div>
            <h3 id="lead-modal-outreach-h" className={SECTION_HEADING}>Outreach</h3>
            <p className="text-xs text-muted-foreground">{blocks.length === 1 ? "One lead" : `${blocks.length} leads, one per campaign or list`}. Each has its own status.</p>
          </div>
          {blocks.map((b, i) => (
            <OutreachBlock key={b.id} block={b} defaultOpen={i === 0} record={i === 0 ? primary : undefined} readOnly={!actions.ignore} />
          ))}
        </section>
      )}

      {sections.includes("meetings") && (
        <section id="lead-modal-meetings" aria-labelledby="lead-modal-meetings-h" className="scroll-mt-2 space-y-3">
          <div>
            <h3 id="lead-modal-meetings-h" className={SECTION_HEADING}>Meetings and notes</h3>
            <p className="text-xs text-muted-foreground">Every meeting with this person and what was said: the summary, key takeaways and next actions of recorded calls. The transcript opens in its own window.</p>
          </div>
          {blocks[0] ? (
            <LeadMeetings lead={{ id: blocks[0].id, name: header.name, email: row.primary_email ?? (blocks[0].lead?.email as string | null | undefined) ?? null, personId }} canWrite={canWrite} />
          ) : (
            <MeetingsAndNotes personId={personId} canWrite={canWrite} />
          )}
        </section>
      )}

      {sections.includes("email") && <EmailSection personId={personId} leadIds={leadIds} />}

      <CrmSection row={row} access={access} person={person} />

      <section id="lead-modal-profile" aria-labelledby="lead-modal-profile-h" className="scroll-mt-2 space-y-4">
        <div>
          <h3 id="lead-modal-profile-h" className={SECTION_HEADING}>Profile</h3>
          <p className="text-xs text-muted-foreground">What LinkedIn and the lead data say about this person.</p>
        </div>
        <ProfileSection row={row} person={person.data ?? null} primary={primary} />
      </section>

      {extra}

      {sections.includes("actions") && (
        <section id="lead-modal-actions" aria-labelledby="lead-modal-actions-h" className="scroll-mt-2 space-y-3">
          <div>
            <h3 id="lead-modal-actions-h" className={SECTION_HEADING}>Actions</h3>
            <p className="text-xs text-muted-foreground">Ignore keeps a lead out of the campaign without deleting it. Nothing here sends a message.</p>
          </div>
          <ActionsSection blocks={blocks} canDelete={actions.delete} />
        </section>
      )}
    </>
  );
}
