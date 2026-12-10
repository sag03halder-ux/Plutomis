/**
 * A job's client shortlists (agency mode): build a shortlist from the pipeline, write a short submission note per candidate (an AI draft is optional,
 * 1 AI credit, and only fills the box), choose what the client sees, then share one private link. The link is shown once; it expires (14 days by
 * default) and can be revoked. The client's answers and name requests come back here. Sharing moves the candidates to Submitted to client.
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Copy, Eye, EyeOff, Link2, Loader2, Plus, Share2, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { InlineNotice } from "@/components/campaigns/targeting";
import { ConfirmDialog, EmptyState, PersonAvatar, SectionCard, StatusBadge, Tag } from "@/components/ds";
import { formatDay, timeAgo } from "@/components/crm/crm-format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { RowsSkeleton } from "@/components/recruit/RecruitBits";
import { useCandidates } from "@/components/recruit/recruit-hooks";
import { agencyApi, SHAREABLE_FIELDS, type PublicShortlist, type ShareField, type Shortlist, type ShortlistItem } from "@/lib/api/recruit-agency-api";
import type { Job } from "@/lib/api/recruit-api";
import { STAGE_LABEL } from "@/lib/recruit";
import { FEEDBACK_LABEL, FEEDBACK_TONE, FIELD_HINT, FIELD_LABEL, NEVER_SHARED } from "@/lib/recruit-agency";
import { AgencyError } from "./AgencyBits";
import { useShortlist, useShortlistActions, useShortlists } from "./agency-hooks";

const LINK_DAYS = [7, 14, 30, 60, 90];

function NewShortlistDialog({ job, open, onOpenChange, onCreated }: { job: Job; open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const list = useCandidates(open ? job.id : undefined, {}, 200);
  const { create } = useShortlistActions();
  const [title, setTitle] = useState("");
  const [hide, setHide] = useState(false);
  const [ids, setIds] = useState<Set<string>>(new Set());
  const pool = (list.data?.items ?? []).filter((c) => c.stage !== "rejected" && c.stage !== "client_rejected");
  useEffect(() => {
    if (!open) return;
    setTitle(`${job.title}: shortlist`);
    setHide(false);
  }, [open, job.title]);
  useEffect(() => { if (open && list.data) setIds(new Set(list.data.items.filter((c) => c.stage === "screening").map((c) => c.id))); }, [open, list.data]);
  const toggle = (id: string) => setIds((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New shortlist</DialogTitle>
          <DialogDescription>Choose who to present to {job.client?.name ?? "the client"}. Candidates in Screening are chosen for you.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div><Label htmlFor="sl-title" className="mb-1.5 block">Title the client sees</Label><Input id="sl-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className="max-sm:h-11" /></div>
          <div className="flex items-center justify-between gap-3 rounded-md border p-3"><Label htmlFor="sl-hide" className="text-sm">Hide names until the client asks</Label><Switch id="sl-hide" checked={hide} onCheckedChange={setHide} /></div>
          <div>
            <p className="mb-2 text-sm font-medium">Candidates ({ids.size} chosen)</p>
            {list.isLoading ? <RowsSkeleton label="Loading candidates" count={2} /> : !pool.length ? <p className="text-sm text-muted-foreground">No candidates in this job yet.</p> : (
              <ul className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-1">
                {pool.map((c) => (
                  <li key={c.id}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-md p-2 hover:bg-muted">
                      <Checkbox checked={ids.has(c.id)} onCheckedChange={() => toggle(c.id)} aria-label={`Choose ${c.name}`} />
                      <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{c.name}</span><span className="line-clamp-1 block text-xs text-muted-foreground">{c.headline}</span></span>
                      <Tag>{STAGE_LABEL[c.stage]}</Tag>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="max-sm:h-11">Cancel</Button>
          <Button disabled={!ids.size || create.isPending || ids.size > 50} onClick={() => create.mutate({ jobId: job.id, body: { title: title.trim() || undefined, hide_names: hide, candidate_ids: [...ids] } }, { onSuccess: (s) => { onOpenChange(false); onCreated(s.id); } })} className="max-sm:h-11">Create shortlist</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ItemCard({ s, it, canWrite }: { s: Shortlist; it: ShortlistItem; canWrite: boolean }) {
  const { updateItem, removeItem, draft } = useShortlistActions();
  const [note, setNote] = useState(it.note ?? "");
  const [aiDraft, setAiDraft] = useState(false);
  useEffect(() => { setNote(it.note ?? ""); setAiDraft(false); }, [it.note]);
  const dirty = (note.trim() || null) !== (it.note ?? null);
  const c = it.candidate;
  return (
    <li className="rounded-lg border p-4" data-testid="shortlist-item">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-3">
          <PersonAvatar name={c.name} src={c.picture_url} className="size-9 shrink-0" />
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 font-medium">{c.name}{s.hide_names && !it.name_revealed && <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground"><EyeOff className="size-3" aria-hidden /> Name hidden</span>}</p>
            <p className="line-clamp-1 text-sm text-muted-foreground">{c.headline || [c.current_title, c.current_company].filter(Boolean).join(" at ")}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Tag>{c.stage_label}</Tag>
          {it.feedback && <StatusBadge tone={FEEDBACK_TONE[it.feedback]}>{FEEDBACK_LABEL[it.feedback]}</StatusBadge>}
          {canWrite && <Button size="icon" variant="ghost" aria-label={`Remove ${c.name} from this shortlist`} onClick={() => removeItem.mutate({ id: s.id, itemId: it.id })} className="size-8 max-sm:size-11"><Trash2 className="size-4" aria-hidden /></Button>}
        </div>
      </div>
      {(it.feedback_comment || (it.name_requested_at && !it.name_revealed)) && (
        <div className="mt-3 space-y-2">
          {it.feedback_comment && <p className="rounded-md bg-muted/60 p-3 text-sm"><span className="font-medium">The client wrote:</span> {it.feedback_comment}<span className="block text-xs text-muted-foreground">{timeAgo(it.feedback_at)}</span></p>}
          {it.name_requested_at && !it.name_revealed && (
            <InlineNotice tone="info" title="The client asked for this name" action={canWrite ? <Button size="sm" onClick={() => updateItem.mutate({ id: s.id, itemId: it.id, body: { name_revealed: true }, success: `${c.name}'s name is now shown to the client` })} className="max-sm:h-11"><Eye aria-hidden /> Show the name</Button> : undefined}>
              Asked {timeAgo(it.name_requested_at)}.
            </InlineNotice>
          )}
        </div>
      )}
      <div className="mt-3">
        <Label htmlFor={`note-${it.id}`} className="mb-1.5 block text-xs text-muted-foreground">Submission note the client reads</Label>
        <Textarea id={`note-${it.id}`} value={note} disabled={!canWrite} onChange={(e) => { setNote(e.target.value); }} rows={3} maxLength={3000} placeholder="Two or three lines: their current role, why they fit, what to explore in the interview." />
        {aiDraft && dirty && <p className="mt-1 text-xs text-muted-foreground">AI draft. Check it, edit it, then save. It is not shared until you save and share.</p>}
        {canWrite && (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" disabled={!dirty || updateItem.isPending} onClick={() => updateItem.mutate({ id: s.id, itemId: it.id, body: { note: note.trim() || null }, success: "Note saved" })} className="max-sm:h-11">Save note</Button>
            <Button size="sm" variant="outline" disabled={draft.isPending} onClick={() => draft.mutate({ id: s.id, itemId: it.id }, { onSuccess: (r) => { setNote(r.draft); setAiDraft(true); } })} className="max-sm:h-11" title="Uses 1 AI credit">
              {draft.isPending && draft.variables?.itemId === it.id ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />} Draft with AI
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

function PreviewDialog({ id, open, onOpenChange }: { id: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [data, setData] = useState<PublicShortlist | null>(null);
  useEffect(() => { if (!open) return; setData(null); agencyApi.preview(id).then(setData).catch((e) => { toast.error("Could not load the preview", { description: e.message }); onOpenChange(false); }); }, [open, id, onOpenChange]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>What the client sees</DialogTitle><DialogDescription>{NEVER_SHARED}</DialogDescription></DialogHeader>
        {!data ? <div className="space-y-3"><Skeleton className="h-5 w-1/2" /><Skeleton className="h-24 w-full" /></div> : (
          <div className="space-y-3" data-testid="shortlist-preview">
            <p className="text-sm text-muted-foreground">{[data.agency && `From ${data.agency}`, data.client && `for ${data.client}`].filter(Boolean).join(" ")} · {data.job.title}</p>
            {data.intro && <p className="rounded-md border p-3 text-sm">{data.intro}</p>}
            {data.candidates.map((c) => (
              <div key={c.item_id} className="rounded-lg border p-3 text-sm">
                <p className="font-medium">{c.name ?? c.label}{c.name_hidden && <span className="ml-2 text-xs font-normal text-muted-foreground">(name hidden)</span>}</p>
                {c.headline && <p className="text-muted-foreground">{c.headline}</p>}
                <p className="mt-1">{[c.current_role, c.location, c.years != null ? `${c.years} years` : null].filter(Boolean).join(" · ")}</p>
                {c.note && <p className="mt-2 whitespace-pre-wrap rounded bg-muted/60 p-2">{c.note}</p>}
                {c.fit?.summary && <p className="mt-2">{c.fit.summary}</p>}
                {c.fit?.matches.length ? <p className="mt-1 text-xs text-muted-foreground">Meets: {c.fit.matches.join(", ")}</p> : null}
                {c.skills?.length ? <p className="mt-1 text-xs text-muted-foreground">Skills: {c.skills.join(", ")}</p> : null}
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SharePanel({ s, canWrite }: { s: Shortlist; canWrite: boolean }) {
  const { createLink, updateLink, revokeLink } = useShortlistActions();
  const [days, setDays] = useState("14");
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const active = s.links.find((l) => l.status === "active") ?? null;
  const latest = s.links[0] ?? null;
  const url = fresh ? `${window.location.origin}${fresh}` : null;
  const copy = () => { if (url) { void navigator.clipboard?.writeText(url); toast.success("Link copied"); } };
  return (
    <SectionCard title="Share with the client" description="One private link. Anyone with it can see this shortlist and answer, without an account.">
      {url && (
        <div className="mb-4 space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3" data-testid="fresh-link">
          <p className="text-sm font-medium">Copy the link now. For safety it is shown only once.</p>
          <div className="flex gap-2"><code className="min-w-0 flex-1 truncate rounded-md border bg-background px-2 py-1.5 text-xs">{url}</code><Button size="sm" variant="outline" onClick={copy} className="max-sm:h-11"><Copy aria-hidden /> Copy</Button></div>
        </div>
      )}
      {active ? (
        <div className="space-y-3">
          <div className="space-y-1 text-sm">
            <p className="flex flex-wrap items-center gap-2"><StatusBadge tone="success">Active</StatusBadge><span>Expires {formatDay(active.expires_at)}</span></p>
            <p className="text-muted-foreground">{active.view_count === 0 ? "Not opened yet" : active.view_count === 1 ? "Opened once" : `Opened ${active.view_count} times`}{active.last_viewed_at ? `, last ${timeAgo(active.last_viewed_at)}` : ""}</p>
          </div>
          {canWrite && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value="" onValueChange={(v) => updateLink.mutate({ linkId: active.id, days: Number(v) })}>
                <SelectTrigger className="h-9 w-48 max-sm:h-11" aria-label="Change the expiry"><SelectValue placeholder="Change expiry" /></SelectTrigger>
                <SelectContent>{LINK_DAYS.map((d) => <SelectItem key={d} value={String(d)}>{d} days from now</SelectItem>)}</SelectContent>
              </Select>
              <Button size="sm" variant="outline" disabled={createLink.isPending} onClick={() => createLink.mutate({ id: s.id, days: Number(days) }, { onSuccess: (r) => setFresh(r.path) })} className="max-sm:h-11"><Link2 aria-hidden /> New link</Button>
              <Button size="sm" variant="ghost" className="text-danger-fg max-sm:h-11" onClick={() => setConfirmRevoke(true)}>Revoke</Button>
            </div>
          )}
          {!url && <p className="text-xs text-muted-foreground">Lost the link? Press New link: the old one stops working.</p>}
        </div>
      ) : (
        <div className="space-y-3">
          {latest && <p className="text-sm text-muted-foreground">The last link was {latest.status === "revoked" ? "revoked" : "expired"}{latest.view_count ? ` after ${latest.view_count} views` : ""}. The client sees "This link is no longer active".</p>}
          {canWrite && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={days} onValueChange={setDays}><SelectTrigger className="h-9 w-40 max-sm:h-11" aria-label="Link expires after"><SelectValue /></SelectTrigger><SelectContent>{LINK_DAYS.map((d) => <SelectItem key={d} value={String(d)}>Expires in {d} days</SelectItem>)}</SelectContent></Select>
              <Button disabled={!s.items.length || createLink.isPending} onClick={() => createLink.mutate({ id: s.id, days: Number(days) }, { onSuccess: (r) => { setFresh(r.path); toast.success("Link ready", { description: r.moved_to_submitted ? `${r.moved_to_submitted} candidates moved to Submitted to client.` : undefined }); } })} className="max-sm:h-11">
                {createLink.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Share2 aria-hidden />} Make the link
              </Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">Making the link moves these candidates to Submitted to client. Nothing is emailed: you send the link yourself.</p>
        </div>
      )}
      <ConfirmDialog open={confirmRevoke} onOpenChange={setConfirmRevoke} title="Revoke the link?" description="The client will see that the link is no longer active. Their answers so far stay here." confirmLabel="Revoke" destructive onConfirm={() => revokeLink.mutateAsync(active!.id).then(() => setFresh(null))} />
    </SectionCard>
  );
}

function ShortlistDetail({ id, job, canWrite, onDeleted }: { id: string; job: Job; canWrite: boolean; onDeleted: () => void }) {
  const q = useShortlist(id);
  const { update, remove, addItems } = useShortlistActions();
  const [preview, setPreview] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [intro, setIntro] = useState<string | null>(null);
  const cands = useCandidates(job.id, {}, 200);
  const [adding, setAdding] = useState("");
  if (q.isError) return <AgencyError error={q.error} what="this shortlist" onRetry={() => q.refetch()} />;
  if (q.isLoading || !q.data) return <RowsSkeleton label="Loading the shortlist" count={3} />;
  const s = q.data;
  const on = new Set(s.items.map((i) => i.candidate.id));
  const addable = (cands.data?.items ?? []).filter((c) => !on.has(c.id) && c.stage !== "rejected" && c.stage !== "client_rejected");
  const setField = (f: ShareField, v: boolean) => update.mutate({ id: s.id, body: { fields: SHAREABLE_FIELDS.filter((x) => (x === f ? v : s.fields.includes(x))) } });
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="break-words text-lg font-semibold">{s.title}</h3>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setPreview(true)} className="max-sm:h-11"><Eye aria-hidden /> Preview</Button>
            {canWrite && <Button size="sm" variant="ghost" className="text-danger-fg max-sm:h-11" onClick={() => setConfirm(true)}><Trash2 aria-hidden /> Delete</Button>}
          </div>
        </div>
        {canWrite && addable.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={adding} onValueChange={setAdding}><SelectTrigger className="h-9 w-full sm:w-72 max-sm:h-11" aria-label="Candidate to add"><SelectValue placeholder="Add from the pipeline" /></SelectTrigger><SelectContent>{addable.map((c) => <SelectItem key={c.id} value={c.id}>{c.name} ({STAGE_LABEL[c.stage]})</SelectItem>)}</SelectContent></Select>
            <Button size="sm" variant="outline" disabled={!adding || addItems.isPending} onClick={() => addItems.mutate({ id: s.id, ids: [adding] }, { onSuccess: () => setAdding("") })} className="max-sm:h-11"><Plus aria-hidden /> Add</Button>
          </div>
        )}
        {!s.items.length ? <EmptyState variant="no-results" title="No candidates on this shortlist" description="Add candidates from the pipeline." className="rounded-xl border border-dashed py-10" /> : (
          <ul className="space-y-3" aria-label="Candidates on this shortlist">{s.items.map((it) => <ItemCard key={it.id} s={s} it={it} canWrite={canWrite} />)}</ul>
        )}
      </div>
      <div className="min-w-0 space-y-4">
        <SharePanel s={s} canWrite={canWrite} />
        <SectionCard title="What the client sees" description={NEVER_SHARED}>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3"><Label htmlFor="sl-hide-names" className="text-sm">Hide names until the client asks</Label><Switch id="sl-hide-names" checked={s.hide_names} disabled={!canWrite || update.isPending} onCheckedChange={(v) => update.mutate({ id: s.id, body: { hide_names: v } })} /></div>
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">For every candidate</legend>
              {SHAREABLE_FIELDS.map((f) => (
                <label key={f} className="flex items-start gap-2 text-sm">
                  <Checkbox checked={s.fields.includes(f)} disabled={!canWrite || update.isPending} onCheckedChange={(v) => setField(f, v === true)} className="mt-0.5" />
                  <span><span className="block">{FIELD_LABEL[f]}</span><span className="block text-xs text-muted-foreground">{FIELD_HINT[f]}</span></span>
                </label>
              ))}
            </fieldset>
            <div>
              <Label htmlFor="sl-intro" className="mb-1.5 block text-sm">A message at the top</Label>
              <Textarea id="sl-intro" value={intro ?? s.intro ?? ""} disabled={!canWrite} onChange={(e) => setIntro(e.target.value)} rows={3} maxLength={2000} placeholder="Here are three people we think fit. Tell us who you want to meet." />
              {canWrite && intro !== null && intro !== (s.intro ?? "") && <Button size="sm" className="mt-2 max-sm:h-11" disabled={update.isPending} onClick={() => update.mutate({ id: s.id, body: { intro: intro.trim() || null } }, { onSuccess: () => { setIntro(null); toast.success("Message saved"); } })}><Check aria-hidden /> Save message</Button>}
            </div>
          </div>
        </SectionCard>
      </div>
      <PreviewDialog id={s.id} open={preview} onOpenChange={setPreview} />
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={`Delete ${s.title}?`} description="Its link stops working and the client's answers are deleted. The candidates stay in the pipeline." confirmLabel="Delete" destructive onConfirm={() => remove.mutateAsync(s.id).then(onDeleted)} />
    </div>
  );
}

export function ShortlistsPanel({ job, canWrite }: { job: Job; canWrite: boolean }) {
  const lists = useShortlists(job.id);
  const [sp, setSp] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const chosen = sp.get("shortlist");
  const setChosen = (id: string | null) => { const p = new URLSearchParams(sp); if (id) p.set("shortlist", id); else p.delete("shortlist"); setSp(p, { replace: true }); };
  const current = useMemo(() => chosen ?? lists.data?.[0]?.id ?? null, [chosen, lists.data]);

  if (lists.isError) return <AgencyError error={lists.error} what="the shortlists" onRetry={() => lists.refetch()} />;
  if (lists.isLoading) return <RowsSkeleton label="Loading the shortlists" count={2} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(lists.data ?? []).map((l) => (
          <button key={l.id} type="button" onClick={() => setChosen(l.id)} aria-pressed={current === l.id} className={`rounded-lg border px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${current === l.id ? "border-primary bg-primary/5" : "hover:bg-muted"}`}>
            <span className="block max-w-[16rem] truncate font-medium">{l.title}</span>
            <span className="block text-xs text-muted-foreground">{l.candidates} candidates · {l.link?.status === "active" ? `shared, ${l.link.view_count} views` : "not shared"}{l.feedback.interested ? ` · ${l.feedback.interested} interested` : ""}{l.feedback.name_requests ? ` · ${l.feedback.name_requests === 1 ? "1 name request" : `${l.feedback.name_requests} name requests`}` : ""}</span>
          </button>
        ))}
        {canWrite && <Button variant="outline" onClick={() => setCreating(true)} className="max-sm:h-11"><Plus aria-hidden /> New shortlist</Button>}
      </div>
      {!lists.data?.length ? (
        <EmptyState
          icon={Share2}
          title="Present candidates to the client"
          description="Pick candidates from the pipeline, write a short note for each, and share one private link. The client answers on each candidate without an account."
          action={canWrite ? { label: "New shortlist", onClick: () => setCreating(true) } : undefined}
          className="rounded-xl border border-dashed py-14"
        />
      ) : current ? (
        <ShortlistDetail key={current} id={current} job={job} canWrite={canWrite} onDeleted={() => setChosen(null)} />
      ) : null}
      <NewShortlistDialog job={job} open={creating} onOpenChange={setCreating} onCreated={(id) => setChosen(id)} />
    </div>
  );
}
