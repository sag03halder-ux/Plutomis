"use client";

/**
 * Recruit > Talent pool (agency mode): one candidate database for the whole agency. Each person is here once (by their LinkedIn identity) with every job
 * they are in, who owns them and when they were last touched. Choose people and put them in another job in one press. No LinkedIn call.
 */
import { safeLinkedInUrl } from "@/lib/safe-link";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { BulkBar, EmptyState, PageContainer, PageHeader, PersonAvatar, SegmentedFilter, Tag } from "@/components/ds";
import { timeAgo } from "@/components/crm/crm-format";
import { RowsSkeleton } from "@/components/recruit/RecruitBits";
import { useRecruitJobs } from "@/components/recruit/recruit-hooks";
import { AgencyError, OwnerNotice } from "@/components/recruit/agency/AgencyBits";
import { ContactDetails } from "@/components/recruit/agency/ContactDetails";
import { useAddPoolToJob, useMemberNames, usePool, useReassignPerson, type PoolFilters } from "@/components/recruit/agency/agency-hooks";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { PoolPerson } from "@/lib/api/recruit-agency-api";
import { STAGE_LABEL } from "@/lib/recruit";

/** Choose a job and add the people to it; warns first about people a colleague owns. */
export function AddToJobDialog({ people, open, onOpenChange, onDone }: { people: PoolPerson[]; open: boolean; onOpenChange: (o: boolean) => void; onDone?: () => void }) {
  const jobs = useRecruitJobs();
  const add = useAddPoolToJob();
  const { me, nameOf } = useMemberNames();
  const [jobId, setJobId] = useState("");
  const others = people.filter((p) => p.owner_id && p.owner_id !== me);
  const open_ = (jobs.data ?? []).filter((j) => j.status !== "closed");
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setJobId(""); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add {people.length === 1 ? people[0].name : `${people.length} people`} to a job</DialogTitle>
          <DialogDescription>They join the job's pipeline at Sourced with their fit worked out. Nobody is contacted.</DialogDescription>
        </DialogHeader>
        <Select value={jobId} onValueChange={setJobId}>
          <SelectTrigger aria-label="Job" className="max-sm:h-11"><SelectValue placeholder={jobs.isLoading ? "Loading jobs" : "Choose a job"} /></SelectTrigger>
          <SelectContent>{open_.map((j) => <SelectItem key={j.id} value={j.id}>{j.title}{j.client ? ` (${j.client.name})` : ""}</SelectItem>)}</SelectContent>
        </Select>
        {others.length > 0 && (
          <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="note" data-testid="owner-warning">
            <p className="font-medium">{others.length === 1 ? "1 person belongs to a colleague" : `${others.length} people belong to colleagues`}</p>
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {others.slice(0, 5).map((p) => <li key={p.id}>{p.name}: {nameOf(p.owner_id)}{p.last_touched_at ? `, last touched ${timeAgo(p.last_touched_at)}` : ""}</li>)}
            </ul>
            <p className="mt-1 text-muted-foreground">You can still add them. Check with the owner before reaching out.</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="max-sm:h-11">Cancel</Button>
          <Button
            disabled={!jobId || add.isPending}
            className="max-sm:h-11"
            onClick={() => add.mutate({ jobId, ids: people.map((p) => p.id) }, {
              onSuccess: (r) => {
                const job = open_.find((j) => j.id === jobId);
                toast.success(r.added === 1 ? `1 person added to ${job?.title ?? "the job"}` : `${r.added} people added to ${job?.title ?? "the job"}`, { description: r.already_in_job ? `${r.already_in_job} already in that job.` : "Nobody is contacted until you start a sequence." });
                onOpenChange(false);
                setJobId("");
                onDone?.();
              },
            })}
          >
            <UserPlus aria-hidden /> Add to job
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonSheet({ p, onClose, canWrite }: { p: PoolPerson | null; onClose: () => void; canWrite: boolean }) {
  const { me, nameOf } = useMemberNames();
  const { isAdmin } = useWorkspaceRole();
  const reassign = useReassignPerson();
  const [adding, setAdding] = useState(false);
  return (
    <Sheet open={!!p} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-lg" data-testid="pool-person">
        {p && (
          <>
            <SheetHeader className="space-y-3 p-6 pb-4">
              <div className="flex items-start gap-3">
                <PersonAvatar name={p.name} src={p.picture_url} className="size-12 shrink-0" />
                <div className="min-w-0">
                  <SheetTitle className="break-words text-left">{p.name}</SheetTitle>
                  <SheetDescription className="break-words text-left">{p.headline || "No headline"}</SheetDescription>
                  <p className="mt-1 text-xs text-muted-foreground">{[p.location, `owner ${nameOf(p.owner_id)}`, p.last_touched_at ? `touched ${timeAgo(p.last_touched_at)}` : null].filter(Boolean).join(" · ")}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {canWrite && <Button size="sm" onClick={() => setAdding(true)} className="max-sm:h-11"><UserPlus aria-hidden /> Add to job</Button>}
                {safeLinkedInUrl(p.profile_url) && <Button asChild size="sm" variant="ghost" className="max-sm:h-11"><a href={safeLinkedInUrl(p.profile_url) ?? undefined} target="_blank" rel="noreferrer noopener"><ExternalLink aria-hidden /> LinkedIn profile</a></Button>}
              </div>
            </SheetHeader>
            <section className="space-y-2 border-t px-6 py-4">
              <h3 className="text-sm font-semibold">Owner</h3>
              <OwnerNotice what="this person" ownerId={p.owner_id} touchedAt={p.last_touched_at} canReassign={canWrite && (isAdmin || !p.owner_id || p.owner_id === me)} busy={reassign.isPending} onReassign={(to) => reassign.mutate({ id: p.id, owner: to }, { onSuccess: onClose })} />
              {!(canWrite && (isAdmin || !p.owner_id || p.owner_id === me)) && <p className="text-xs text-muted-foreground">Only the owner or a workspace admin can change the owner.</p>}
            </section>
            <ContactDetails owner={{ kind: "pool", id: p.id }} />
            <section className="space-y-2 border-t px-6 py-4">
              <h3 className="text-sm font-semibold">Jobs</h3>
              {!p.jobs.length ? <p className="text-sm text-muted-foreground">Not in any job right now.</p> : (
                <ul className="space-y-1.5 text-sm">{p.jobs.map((j) => <li key={j.candidate_id} className="flex flex-wrap items-center justify-between gap-2"><Link className="underline underline-offset-2" to={`/recruit/jobs/${j.job_id}?candidate=${j.candidate_id}`}>{j.title}</Link><Tag>{STAGE_LABEL[j.stage] ?? j.stage}</Tag></li>)}</ul>
              )}
            </section>
            {p.skills.length > 0 && (
              <section className="space-y-2 border-t px-6 py-4">
                <h3 className="text-sm font-semibold">Skills</h3>
                <div className="flex flex-wrap gap-1.5">{p.skills.map((s) => <Tag key={s}>{s}</Tag>)}</div>
              </section>
            )}
            <AddToJobDialog people={[p]} open={adding} onOpenChange={setAdding} />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

export default function RecruitPool() {
  const { canWrite } = useWorkspaceRole();
  const { me, nameOf } = useMemberNames();
  const [q, setQ] = useState("");
  const [owner, setOwner] = useState<"all" | "me">("all");
  const [inJobs, setInJobs] = useState<"any" | "none" | "some">("any");
  const [otw, setOtw] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Map<string, PoolPerson>>(new Map());
  const [open, setOpen] = useState<PoolPerson | null>(null);
  const [adding, setAdding] = useState(false);
  const f: PoolFilters = useMemo(() => ({ q: q.trim() || undefined, owner_id: owner === "me" && me ? me : undefined, in_jobs: inJobs === "any" ? undefined : inJobs, open_to_work: otw || undefined, offset }), [q, owner, me, inJobs, otw, offset]);
  const pool = usePool(f);
  const items = pool.data?.items ?? [];
  const toggle = (p: PoolPerson) => setSelected((s) => { const n = new Map(s); if (n.has(p.id)) n.delete(p.id); else n.set(p.id, p); return n; });
  const filtered = !!q.trim() || owner !== "all" || inJobs !== "any" || otw;
  const reset = (fn: () => void) => { fn(); setOffset(0); };

  return (
    <PageContainer>
      <PageHeader title="Talent pool" documentTitle="Talent pool" description="Everyone you have sourced, once, across every job and client. Search it before you search LinkedIn." />
      <div className="flex flex-wrap items-center gap-3">
        <Input value={q} onChange={(e) => reset(() => setQ(e.target.value))} placeholder="Search name, title, company, skill" aria-label="Search the talent pool" className="h-9 w-full sm:w-72 max-sm:h-11" />
        <SegmentedFilter label="Owner" value={owner} onChange={(v) => reset(() => setOwner(v as "all" | "me"))} options={[{ value: "all", label: "Everyone's" }, { value: "me", label: "Mine" }]} />
        <SegmentedFilter label="In jobs" value={inJobs} onChange={(v) => reset(() => setInJobs(v as typeof inJobs))} options={[{ value: "any", label: "All" }, { value: "some", label: "In a job" }, { value: "none", label: "In no job" }]} />
        <div className="flex items-center gap-2"><Switch id="pool-otw" checked={otw} onCheckedChange={(v) => reset(() => setOtw(v))} /><Label htmlFor="pool-otw" className="text-sm">Open to work</Label></div>
      </div>
      <div className={selected.size ? "mt-4 pb-20" : "mt-4"}>
        {pool.isError ? (
          <AgencyError error={pool.error} what="the talent pool" onRetry={() => pool.refetch()} />
        ) : pool.isLoading ? (
          <RowsSkeleton label="Loading the talent pool" />
        ) : !items.length ? (
          filtered ? <EmptyState variant="no-results" title="Nobody matches" description="Clear the search or the filters." className="rounded-xl border border-dashed py-12" /> : (
            <EmptyState icon={Users} title="Your pool fills as you source" description="Everyone you save to a job lands here once, with their owner. Find candidates from a job's Sourcing tab." action={{ label: "Go to jobs", href: "/recruit" }} className="rounded-xl border border-dashed py-14" />
          )
        ) : (
          <>
            <p className="mb-2 text-sm text-muted-foreground" role="status">{pool.data!.total === 1 ? "1 person" : `${pool.data!.total.toLocaleString("en-US")} people`}</p>
            <ul className="divide-y rounded-xl border bg-card" aria-label="Talent pool">
              {items.map((p) => (
                <li key={p.id} className="flex items-start gap-3 p-3 sm:items-center" data-testid="pool-row">
                  {canWrite && <Checkbox checked={selected.has(p.id)} onCheckedChange={() => toggle(p)} aria-label={`Select ${p.name}`} className="mt-1 sm:mt-0" />}
                  <button type="button" onClick={() => setOpen(p)} className="flex min-w-0 flex-1 items-start gap-3 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <PersonAvatar name={p.name} src={p.picture_url} className="size-9 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{p.name}</span>{p.open_to_work && <Tag>Open to work</Tag>}</span>
                      <span className="line-clamp-1 block text-sm text-muted-foreground">{p.headline || [p.current_title, p.current_company].filter(Boolean).join(" at ") || "No headline"}</span>
                      <span className="mt-1 flex flex-wrap gap-1">{p.jobs.slice(0, 3).map((j) => <Tag key={j.candidate_id}>{j.title}: {STAGE_LABEL[j.stage] ?? j.stage}</Tag>)}{p.jobs.length > 3 && <Tag>+{p.jobs.length - 3} more</Tag>}</span>
                    </span>
                  </button>
                  <span className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">{nameOf(p.owner_id)}<br />{p.last_touched_at ? timeAgo(p.last_touched_at) : ""}</span>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex items-center justify-between gap-2">
              <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))} className="max-sm:h-11">Previous</Button>
              <span className="text-xs text-muted-foreground tabular-nums">{offset + 1} to {offset + items.length}</span>
              <Button variant="outline" size="sm" disabled={pool.data!.next_offset === null} onClick={() => setOffset(pool.data!.next_offset ?? offset)} className="max-sm:h-11">Next</Button>
            </div>
          </>
        )}
      </div>
      <BulkBar count={selected.size} noun="selected" onClear={() => setSelected(new Map())} className="fixed inset-x-4 bottom-4 z-30 shadow-lg sm:inset-x-auto sm:right-8">
        <Button size="sm" variant="ghost" onClick={() => setAdding(true)} className="max-sm:h-11"><UserPlus aria-hidden /> Add to job</Button>
      </BulkBar>
      <AddToJobDialog people={[...selected.values()]} open={adding} onOpenChange={setAdding} onDone={() => setSelected(new Map())} />
      <PersonSheet p={open} onClose={() => setOpen(null)} canWrite={canWrite} />
    </PageContainer>
  );
}
