"use client";

/**
 * The context panel of the unified inbox: tabs, not one long scroll (design doc section 7). Person, Activity, Meetings and Tasks for the
 * lead of the open conversation. It reuses the CRM pieces (editable person fields, the timeline, meetings and notes) so a change made
 * here is the same change as on the record page.
 */
import { safeLinkedInUrl } from "@/lib/safe-link";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CalendarPlusIcon, CheckIcon, ExternalLinkIcon, Loader2Icon, MapPinIcon, MailIcon, PlusIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { NewMeetingDialog } from "@/components/calendar/NewMeetingDialog";
import { PersonDetailsFields, SaveIndicator, usePersonSave } from "@/components/crm/PersonDetailsFields";
import { Timeline } from "@/components/crm/Timeline";
import { MeetingsAndNotes } from "@/components/meeting-notes/MeetingsAndNotes";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useViewerTimeZone } from "@/hooks/useBooking";
import { usePropertyDefinitions, useWorkspaceRole } from "@/hooks/useCrm";
import { apiMessage, useLeadDetail } from "@/hooks/useInbox";
import { useCreateTask, useTasks, useUpdateTask } from "@/hooks/useTasks";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { crmApi } from "@/lib/api/crm-api";
import type { InboxItem } from "@/lib/api/inbox-api";
import { leadsApi } from "@/lib/api/leads-api";
import { INTENT_META, relativeTime } from "@/lib/inbox-ui";
import { statusColor, statusLabel } from "@/lib/lead-status";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

const TABS = ["person", "activity", "meetings", "tasks"] as const;
type Tab = (typeof TABS)[number];

export function ContextPanel({ item, onClose, className }: { item: InboxItem; onClose?: () => void; className?: string }) {
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const lead = useLeadDetail(item.lead.id);
  const l = lead.data as any;
  const personId = (l?.person_id ?? null) as string | null;
  const [tab, setTab] = useState<Tab>("person");
  const [tz] = useViewerTimeZone();
  const [booking, setBooking] = useState(false);
  const profileUrl = safeLinkedInUrl(l?.profile_url ?? l?.profileUrl);

  if (!item.lead.id) {
    return (
      <aside className={cn("flex h-full flex-col border-l bg-card", className)} aria-label="Details">
        <PanelHead onClose={onClose} title="Details" />
        <div className="space-y-2 p-4 text-sm">
          <p className="font-medium">{item.lead.name}</p>
          <p className="text-muted-foreground">This email is not linked to a person yet. Link it from the thread, or add the sender as a lead.</p>
        </div>
      </aside>
    );
  }

  return (
    <aside className={cn("flex h-full min-h-0 flex-col border-l bg-card", className)} aria-label="Details" data-workspace={workspaceId ?? ""}>
      <PanelHead onClose={onClose} title="Details" />
      <div className="shrink-0 space-y-3 border-b px-4 pb-3">
        <div className="flex items-start gap-3">
          <PersonAvatar name={item.lead.name} src={item.lead.avatar_url} className="size-11" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{item.lead.name}</div>
            <div className="line-clamp-2 text-xs text-muted-foreground">{item.lead.headline || item.lead.company || "No headline"}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {item.lead.stage && <span className={cn("rounded-full px-2 py-0.5 text-[10.5px] font-medium", statusColor(item.lead.stage))}>{statusLabel(item.lead.stage)}</span>}
              {item.lead.hot && <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[10.5px] font-medium text-danger-fg">Hot</span>}
              {item.lead.score !== null && <span className="rounded-full bg-muted px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground">Score {item.lead.score}</span>}
              {item.intent && <span className="rounded-full bg-info-bg px-2 py-0.5 text-[10.5px] font-medium text-info-fg" title={item.intent.reason}>{INTENT_META[item.intent.label].text}</span>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {canWrite && <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setBooking(true)}><CalendarPlusIcon className="mr-1.5 size-3.5" />Book a meeting</Button>}
          {personId && <Button asChild size="sm" variant="outline" className="h-8"><Link to={`/crm/people/${personId}`}><ExternalLinkIcon className="mr-1.5 size-3.5" />Open record</Link></Button>}
          {profileUrl && <Button asChild size="sm" variant="outline" className="h-8"><a href={profileUrl} target="_blank" rel="noreferrer">LinkedIn</a></Button>}
        </div>
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex min-h-0 flex-1 flex-col">
        <TabsList className="mx-4 mt-3 grid shrink-0 grid-cols-4" aria-label="Details sections">
          <TabsTrigger value="person" className="text-xs">Person</TabsTrigger>
          <TabsTrigger value="activity" className="text-xs">Activity</TabsTrigger>
          <TabsTrigger value="meetings" className="text-xs">Meetings</TabsTrigger>
          <TabsTrigger value="tasks" className="text-xs">Tasks</TabsTrigger>
        </TabsList>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <TabsContent value="person" className="mt-0"><PersonTab item={item} lead={l} loading={lead.isLoading} error={lead.isError ? apiMessage(lead.error) : null} onRetry={() => lead.refetch()} personId={personId} canWrite={canWrite} /></TabsContent>
          <TabsContent value="activity" className="mt-0"><ActivityTab item={item} lead={l} personId={personId} /></TabsContent>
          <TabsContent value="meetings" className="mt-0"><MeetingsAndNotes leadId={item.lead.id} personId={personId} canWrite={canWrite} /></TabsContent>
          <TabsContent value="tasks" className="mt-0"><TasksTab leadId={item.lead.id} canWrite={canWrite} /></TabsContent>
        </div>
      </Tabs>
      <NewMeetingDialog open={booking} onOpenChange={setBooking} viewerTz={tz} lead={{ id: item.lead.id, name: item.lead.name, email: l?.email ?? null, personId }} />
    </aside>
  );
}

function PanelHead({ title, onClose }: { title: string; onClose?: () => void }) {
  return (
    <div className="flex h-12 shrink-0 items-center justify-between px-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
      {onClose && <Button type="button" variant="ghost" size="icon" className="size-7" onClick={onClose} aria-label="Close details"><XIcon className="size-4" /></Button>}
    </div>
  );
}

function PersonTab({ item, lead, loading, error, onRetry, personId, canWrite }: { item: InboxItem; lead: any; loading: boolean; error: string | null; onRetry: () => void; personId: string | null; canWrite: boolean }) {
  const { workspaceId } = useWorkspace();
  if (loading) return <div className="space-y-3" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8 w-full" />)}</div>;
  if (error) return <div className="space-y-2 text-sm"><p className="text-destructive">{error}</p><Button size="sm" variant="outline" onClick={onRetry}>Try again</Button></div>;
  return (
    <div className="space-y-5">
      <dl className="space-y-2 text-sm">
        {(lead?.current_company || item.lead.company) && <Row label="Company">{lead?.current_company ?? item.lead.company}</Row>}
        {lead?.location && <Row label="Location"><span className="inline-flex items-center gap-1"><MapPinIcon className="size-3 text-muted-foreground" />{lead.location}</span></Row>}
        {lead?.email && <Row label="Email"><span className="inline-flex min-w-0 items-center gap-1"><MailIcon className="size-3 shrink-0 text-muted-foreground" /><span className="truncate">{lead.email}</span></span></Row>}
        {item.campaign && <Row label="Campaign">{item.campaign.name}</Row>}
        {item.assigned_to && <Row label="Assigned to">{item.assigned_to.name}</Row>}
      </dl>
      {personId ? <PersonFields personId={personId} canWrite={canWrite} /> : <NotesBox leadId={item.lead.id!} initial={lead?.notes ?? ""} workspaceId={workspaceId} canWrite={canWrite} />}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="grid grid-cols-[6.5rem_1fr] items-baseline gap-2"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{children}</dd></div>;
}

function PersonFields({ personId, canWrite }: { personId: string; canWrite: boolean }) {
  const { workspaceId } = useWorkspace();
  const save = usePersonSave(personId);
  const person = useQuery({ queryKey: queryKeys.crm.person(workspaceId, personId), queryFn: ({ signal }) => crmApi.getPerson(personId, signal), enabled: !!workspaceId });
  if (person.isLoading) return <Skeleton className="h-24 w-full" />;
  if (!person.data) return null;
  return (
    <section aria-label="CRM details" className="space-y-3 border-t pt-4">
      <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">CRM details</h3><SaveIndicator pending={save.isPending} saved={false} /></div>
      <PersonDetailsFields person={person.data} canWrite={canWrite} onSave={(patch) => save.mutate(patch)} />
    </section>
  );
}

function NotesBox({ leadId, initial, workspaceId, canWrite }: { leadId: string; initial: string; workspaceId: string | null; canWrite: boolean }) {
  const [notes, setNotes] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!workspaceId) return;
    setSaving(true);
    const { error } = await leadsApi.updateLeadNotes(leadId, notes, workspaceId);
    setSaving(false);
    if (error) { toast.error("Could not save the notes", { description: error.message }); return; }
    setSaved(notes);
    toast.success("Notes saved");
  };
  return (
    <section aria-label="Notes" className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-semibold">Notes</h3>
      <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} disabled={!canWrite} rows={4} placeholder="Add notes about this person" className="text-sm" />
      {canWrite && notes !== saved && (
        <div className="flex gap-2"><Button size="sm" onClick={save} disabled={saving}>{saving && <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />}Save</Button><Button size="sm" variant="ghost" onClick={() => setNotes(saved)}>Undo</Button></div>
      )}
    </section>
  );
}

function ActivityTab({ item, lead, personId }: { item: InboxItem; lead: any; personId: string | null }) {
  const { workspaceId } = useWorkspace();
  const { data: members = [] } = useWorkspaceMembers();
  const { data: defs = [] } = usePropertyDefinitions("person");
  const timeline = useInfiniteQuery({
    queryKey: queryKeys.crm.timeline(workspaceId, personId ?? ""),
    queryFn: ({ pageParam, signal }) => crmApi.timeline(personId!, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_before,
    enabled: !!workspaceId && !!personId,
  });
  const events = timeline.data?.pages.flatMap((p) => p.items) ?? [];
  const memberName = (uid: string) => members.find((m) => m.user_id === uid)?.name ?? "Member";
  // a lead without a CRM person has no timeline of events: show the dates the lead row keeps
  const fallback = useMemo(() => {
    const rows: { label: string; at: string }[] = [];
    const add = (label: string, at?: string | null) => { if (at) rows.push({ label, at }); };
    add("Profile viewed", lead?.profile_viewed_date);
    add("Connection request sent", lead?.sent_date);
    add("Connection accepted", lead?.accepted_date);
    add("Replied", lead?.response_date);
    add("Follow up sent", lead?.last_follow_up_date);
    add("Last message in this chat", item.last_message.at);
    return rows.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }, [lead, item.last_message.at]);
  if (!personId) {
    return fallback.length === 0 ? <p className="text-sm text-muted-foreground">No activity yet.</p> : (
      <ol className="space-y-3 border-l pl-4">
        {fallback.map((r) => <li key={r.label} className="relative text-sm"><span aria-hidden className="absolute -left-[1.3rem] top-1.5 size-2 rounded-full bg-primary/60" />{r.label}<span className="block text-xs text-muted-foreground">{new Date(r.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ({relativeTime(r.at)} ago)</span></li>)}
      </ol>
    );
  }
  if (timeline.isLoading) return <div className="space-y-3" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>;
  if (timeline.isError) return <div className="space-y-2 text-sm"><p className="text-destructive">{apiMessage(timeline.error)}</p><Button size="sm" variant="outline" onClick={() => timeline.refetch()}>Try again</Button></div>;
  return <Timeline events={events} defs={defs} memberName={memberName} hasMore={!!timeline.hasNextPage} loadingMore={timeline.isFetchingNextPage} onLoadMore={() => timeline.fetchNextPage()} />;
}

function TasksTab({ leadId, canWrite }: { leadId: string; canWrite: boolean }) {
  const tasks = useTasks({ linked_type: "lead", linked_id: leadId, status: "backlog,todo,in_progress,in_review", limit: 20 });
  const create = useCreateTask();
  const update = useUpdateTask();
  const [title, setTitle] = useState("");
  const add = () => {
    const t = title.trim();
    if (!t) return;
    create.mutate({ title: t, links: [{ type: "lead", id: leadId }] }, { onSuccess: () => { setTitle(""); toast.success("Task added"); }, onError: (e) => toast.error("Could not add the task", { description: apiMessage(e) }) });
  };
  const list = tasks.data?.tasks ?? [];
  return (
    <div className="space-y-3">
      {canWrite && (
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task for this person" aria-label="New task" className="h-9 text-sm" />
          <Button type="submit" size="sm" className="h-9" disabled={!title.trim() || create.isPending}><PlusIcon className="size-4" /><span className="sr-only">Add task</span></Button>
        </form>
      )}
      {tasks.isLoading ? <Skeleton className="h-10 w-full" /> : tasks.isError ? (
        <p className="text-sm text-destructive">Tasks did not load. <button type="button" className="underline" onClick={() => tasks.refetch()}>Try again</button></p>
      ) : list.length === 0 ? <p className="text-sm text-muted-foreground">No open tasks for this person.</p> : (
        <ul className="divide-y rounded-lg border">
          {list.map((t) => (
            <li key={t.id} className="flex items-center gap-2.5 px-3 py-2">
              <button type="button" disabled={!canWrite} onClick={() => update.mutate({ id: t.id, patch: { status: "done" } })} aria-label={`Mark ${t.title} done`} className="flex size-4.5 shrink-0 items-center justify-center rounded-full border text-transparent hover:border-primary hover:text-primary disabled:opacity-50"><CheckIcon className="size-3" /></button>
              <div className="min-w-0 flex-1"><div className="truncate text-sm">{t.title}</div>{t.due_at && <div className="text-[11px] text-muted-foreground">Due {new Date(t.due_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>}</div>
              <Link to={`/tasks?task=${t.id}`} className="text-[11px] text-muted-foreground hover:text-foreground">{t.key}</Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
