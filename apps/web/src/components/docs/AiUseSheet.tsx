"use client";

/**
 * "AI use" of one doc (Company Brain, migration 66): its role, which AI jobs read it, audience tags, whether the text may be said
 * to leads, where it is used right now (last read time per job) and a preview of what a chosen job would see.
 * Changes are made in a draft and saved with one button, so nothing changes by accident.
 */

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { AlertTriangleIcon, EyeIcon, Loader2Icon, LockIcon, PlusIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { docsApi, type AudienceTag, type DocAiUse } from "@/lib/api/docs-api";
import { AI_JOBS, DOC_ROLES, JOB_HINT, JOB_LABEL, ROLE_HINT, ROLE_LABEL, isLeadFacing, type AiJob, type DocRole, type KnowledgeVisibility } from "@/lib/docs-ai";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

const NO_ROLE = "__none";

interface Draft {
  role: DocRole | null;
  jobs: AiJob[];
  visibility: KnowledgeVisibility;
  tags: AudienceTag[];
}

const fromServer = (u: DocAiUse): Draft => ({ role: u.doc_role, jobs: u.ai_jobs, visibility: u.knowledge_visibility, tags: u.audience_tags });
const sameDraft = (a: Draft, b: Draft) =>
  a.role === b.role && a.visibility === b.visibility && [...a.jobs].sort().join() === [...b.jobs].sort().join() &&
  a.tags.map((t) => `${t.scope}:${t.tag_text}`).sort().join("|") === b.tags.map((t) => `${t.scope}:${t.tag_text}`).sort().join("|");

function PreviewBox({ docId, defaultJob, jobs }: { docId: string; defaultJob: AiJob; jobs: AiJob[] }) {
  const { workspaceId } = useWorkspace();
  const [job, setJob] = useState<AiJob>(defaultJob);
  useEffect(() => setJob(defaultJob), [defaultJob]);
  const q = useQuery({
    queryKey: queryKeys.docs.aiPreview(workspaceId, docId, job),
    queryFn: ({ signal }) => docsApi.aiPreview(docId, job, signal),
    enabled: !!workspaceId,
    gcTime: 0,
  });
  return (
    <div className="space-y-3" data-testid="ai-preview">
      <div className="flex items-center gap-2">
        <Label htmlFor="ai-preview-job" className="shrink-0 text-xs text-muted-foreground">As seen by</Label>
        <Select value={job} onValueChange={(v) => setJob(v as AiJob)}>
          <SelectTrigger id="ai-preview-job" className="h-8 flex-1"><SelectValue /></SelectTrigger>
          <SelectContent>
            {AI_JOBS.map((j) => <SelectItem key={j} value={j}>{JOB_LABEL[j]}{jobs.includes(j) ? "" : " (not tagged)"}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : q.isError ? (
        <p className="text-sm text-destructive">Could not load the preview. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
      ) : !q.data!.readable ? (
        <div className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground" role="status">
          <p className="font-medium text-foreground">{JOB_LABEL[job]} does not read this doc.</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">{q.data!.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {q.data!.chunk_count} passage{q.data!.chunk_count === 1 ? "" : "s"} from version {q.data!.version}.{" "}
            {q.data!.quotable_to_leads ? "It may say this to leads." : "It never quotes this to a lead."}
            {q.data!.truncated && " Showing the first part."}
          </p>
          <ScrollArea className="h-56 rounded-lg border">
            <ol className="divide-y">
              {q.data!.chunks.map((c) => (
                <li key={c.index} className="space-y-1 p-3">
                  {c.heading_path && <p className="text-xs font-medium text-muted-foreground">{c.heading_path}</p>}
                  <p className="whitespace-pre-wrap text-sm">{c.text}</p>
                </li>
              ))}
            </ol>
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

export function AiUseSheet({ docId, open, onOpenChange, canEdit }: { docId: string; open: boolean; onOpenChange: (o: boolean) => void; canEdit: boolean }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: queryKeys.docs.aiUse(workspaceId, docId),
    queryFn: ({ signal }) => docsApi.aiUse(docId, signal),
    enabled: open,
    gcTime: 0,
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tagText, setTagText] = useState("");
  useEffect(() => { if (q.data) setDraft(fromServer(q.data)); }, [q.data]);

  const server = q.data;
  const dirty = !!(server && draft && !sameDraft(fromServer(server), draft));
  const editable = canEdit && !!server?.can_edit;
  const adminOnly = !server?.can_set_lead_facing;

  const save = useMutation({
    mutationFn: () => docsApi.setAiUse(docId, {
      doc_role: draft!.role,
      ai_jobs: draft!.jobs,
      knowledge_visibility: draft!.visibility,
      audience_tags: draft!.tags.map((t) => ({ scope: t.scope, tag_text: t.tag_text, entity_id: t.entity_id })),
    }),
    onSuccess: (r) => {
      qc.setQueryData(queryKeys.docs.aiUse(workspaceId, docId), r);
      void qc.invalidateQueries({ queryKey: queryKeys.docs.tree(workspaceId) });
      void qc.invalidateQueries({ queryKey: queryKeys.docs.botTagSources(workspaceId, null) });
      toast.success("AI use saved");
    },
    onError: (e: Error) => toast.error(e.message || "Could not save"),
  });

  const toggleJob = (job: AiJob, on: boolean) =>
    setDraft((d) => (d ? { ...d, jobs: on ? [...d.jobs.filter((j) => j !== job), job] : d.jobs.filter((j) => j !== job) } : d));
  const addTag = () => {
    const text = tagText.trim();
    if (!text || !draft) return;
    if (!draft.tags.some((t) => t.scope === "segment" && t.tag_text.toLowerCase() === text.toLowerCase())) setDraft({ ...draft, tags: [...draft.tags, { scope: "segment", tag_text: text.slice(0, 100), entity_id: null }] });
    setTagText("");
  };

  const previewJob = useMemo<AiJob>(() => draft?.jobs[0] ?? server?.ai_jobs[0] ?? "copilot", [draft?.jobs, server?.ai_jobs]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="space-y-1 border-b p-5 pr-12 text-left">
          <SheetTitle>AI use</SheetTitle>
          <SheetDescription>Choose which AI reads this doc. A doc with no job is read by no AI.</SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5">
          {q.isLoading || (q.data && !draft) ? (
            <div className="space-y-3" aria-busy="true" aria-label="Loading AI use"><Skeleton className="h-9 w-full" /><Skeleton className="h-40 w-full" /><Skeleton className="h-24 w-full" /></div>
          ) : q.isError ? (
            <div className="space-y-2 text-sm"><p className="text-destructive">Could not load the AI use of this doc.</p><Button variant="outline" size="sm" onClick={() => void q.refetch()}>Try again</Button></div>
          ) : server && draft ? (
            <>
              {server.blocked.length > 0 && (
                <Alert>
                  <AlertTriangleIcon className="size-4" />
                  <AlertDescription><ul className="space-y-0.5">{server.blocked.map((b) => <li key={b}>{b}</li>)}</ul></AlertDescription>
                </Alert>
              )}
              {!editable && <p className="text-sm text-muted-foreground">You can see this but not change it.</p>}

              <section className="space-y-2">
                <Label htmlFor="ai-role" className="text-sm font-semibold">Role</Label>
                <Select value={draft.role ?? NO_ROLE} onValueChange={(v) => setDraft({ ...draft, role: v === NO_ROLE ? null : (v as DocRole) })} disabled={!editable}>
                  <SelectTrigger id="ai-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_ROLE}>No role</SelectItem>
                    {DOC_ROLES.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{draft.role ? ROLE_HINT[draft.role] : "A role is a label. It does not give any AI access by itself."}</p>
              </section>

              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold">Which AI reads this</legend>
                <ul className="divide-y rounded-lg border" aria-label="AI jobs">
                  {AI_JOBS.map((job) => {
                    const on = draft.jobs.includes(job);
                    const locked = isLeadFacing(job) && adminOnly && !on;
                    return (
                      <li key={job} className="flex items-start gap-3 p-3">
                        <Checkbox id={`job-${job}`} checked={on} onCheckedChange={(v) => toggleJob(job, !!v)} disabled={!editable || locked} className="mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <Label htmlFor={`job-${job}`} className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                            {JOB_LABEL[job]}
                            {isLeadFacing(job) && <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">Reaches leads</Badge>}
                            {locked && <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground"><LockIcon className="size-3" /> Admins and owners</span>}
                          </Label>
                          <p className="text-xs text-muted-foreground">{JOB_HINT[job]}</p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>

              <section className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="ai-shareable" className="text-sm font-semibold">May be said to leads</Label>
                    <p className="text-xs text-muted-foreground">
                      {draft.visibility === "shareable" ? "Shareable: the reply and booking AI may quote it." : "Internal: it guides the AI but is never quoted to a lead."}
                    </p>
                  </div>
                  <Switch id="ai-shareable" checked={draft.visibility === "shareable"} disabled={!editable || (adminOnly && draft.visibility !== "shareable")} onCheckedChange={(v) => setDraft({ ...draft, visibility: v ? "shareable" : "internal" })} />
                </div>
                {adminOnly && draft.visibility !== "shareable" && <p className="flex items-center gap-1 text-xs text-muted-foreground"><LockIcon className="size-3" /> Only admins and owners can make a doc shareable.</p>}
              </section>

              <section className="space-y-2">
                <Label htmlFor="ai-tag" className="text-sm font-semibold">Applies to</Label>
                <div className="flex flex-wrap gap-1.5" aria-label="Audience tags">
                  {draft.tags.length === 0 && <span className="text-xs text-muted-foreground">Everyone. Add a segment like "enterprise" to narrow it.</span>}
                  {draft.tags.map((t) => (
                    <Badge key={`${t.scope}:${t.tag_text}`} variant="secondary" className="gap-1 pr-1">
                      {t.scope !== "segment" && <span className="text-muted-foreground">{t.scope === "campaign" ? "Campaign" : "Sheet"}:</span>}
                      {t.tag_text}
                      {editable && <button type="button" aria-label={`Remove ${t.tag_text}`} className="rounded-sm p-0.5 hover:bg-background" onClick={() => setDraft({ ...draft, tags: draft.tags.filter((x) => x !== t) })}><XIcon className="size-3" /></button>}
                    </Badge>
                  ))}
                </div>
                {editable && (
                  <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); addTag(); }}>
                    <Input id="ai-tag" value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder="Add a segment" maxLength={100} className="h-8" />
                    <Button type="submit" variant="outline" size="sm" disabled={!tagText.trim() || draft.tags.length >= 20}><PlusIcon /> Add</Button>
                  </form>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Where this is used</h3>
                {server.used_by.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No AI job reads this doc yet.</p>
                ) : (
                  <ul className="divide-y rounded-lg border text-sm" aria-label="Where this doc is used">
                    {server.used_by.map((u) => (
                      <li key={u.job} className="flex items-center justify-between gap-3 p-3">
                        <span className="font-medium">{u.label}</span>
                        <span className="text-right text-xs text-muted-foreground">
                          {u.last_used_at ? <>Last read {formatDistanceToNow(new Date(u.last_used_at), { addSuffix: true })}{u.last_version ? `, version ${u.last_version}` : ""}</> : "Not read yet"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold"><EyeIcon className="size-4" /> Preview what the AI sees</h3>
                <PreviewBox docId={docId} defaultJob={previewJob} jobs={server.ai_jobs} />
              </section>

              {server.imports.length > 0 && (
                <section className="space-y-1 border-t pt-4 text-xs text-muted-foreground">
                  <h3 className="text-sm font-semibold text-foreground">Imported</h3>
                  {server.imports.map((i) => (
                    <p key={i.id}>
                      From {i.file_name ?? i.source_url ?? "pasted text"} ({i.source_type.toUpperCase()}) {formatDistanceToNow(new Date(i.created_at), { addSuffix: true })}.
                      {i.warnings.length > 0 && ` ${i.warnings.length} note${i.warnings.length === 1 ? "" : "s"} when it was converted.`}
                    </p>
                  ))}
                </section>
              )}
            </>
          ) : null}
        </div>

        {editable && (
          <SheetFooter className={cn("flex-row items-center justify-between gap-2 border-t p-4 sm:justify-between")}>
            <p className="text-xs text-muted-foreground" role="status">{dirty ? "You have unsaved changes." : "Saved."}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={!dirty || save.isPending} onClick={() => server && setDraft(fromServer(server))}>Reset</Button>
              <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2Icon className="animate-spin" />} Save</Button>
            </div>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
