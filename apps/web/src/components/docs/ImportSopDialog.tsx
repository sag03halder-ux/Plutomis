"use client";

/**
 * Import SOP: bring a PDF, Word file, Markdown, text, pasted text or a web link into Docs.
 * Step 1 picks the source (dropzone, paste, link). Step 2 shows the converted text with warnings, lets the person fix the title,
 * the text, the role and the AI jobs, optionally tidy the structure with AI (shown as a diff), and confirm. Nothing is saved until
 * "Import as doc". New imports are read by Pluto only unless the person chooses more.
 */

import { isCreditsExhaustedMessage } from "@/lib/credits-exhausted";
import { useCallback, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangleIcon, CheckIcon, FileUpIcon, Loader2Icon, LockIcon, SparklesIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { docsApi, type ImportCleanupResult, type ImportPreview, type ImportSourceInput } from "@/lib/api/docs-api";
import { AI_JOBS, DOC_ROLES, JOB_HINT, JOB_LABEL, ROLE_LABEL, isLeadFacing, type AiJob, type DocRole } from "@/lib/docs-ai";
import { formatBytes } from "@/lib/docs/size";
import { cleanupOverMaxMessage, cleanupPartsSummary, cleanupProgressMessage, cleanupState } from "@/lib/docs/import-cleanup";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

const ACCEPT = ".pdf,.docx,.md,.markdown,.txt";
const MAX_MB = 20;
type Tab = "file" | "paste" | "url";

export function ImportSopDialog({ open, onOpenChange, folderId = null }: { open: boolean; onOpenChange: (o: boolean) => void; folderId?: string | null }) {
  const { workspaceId } = useWorkspace();
  const { isAdmin } = useWorkspaceRole();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<Tab>("file");
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [source, setSource] = useState<ImportSourceInput | null>(null);

  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [title, setTitle] = useState("");
  const [markdown, setMarkdown] = useState("");
  const [role, setRole] = useState<DocRole | null>("sop");
  const [jobs, setJobs] = useState<AiJob[]>(["copilot"]);
  const [cleanup, setCleanup] = useState<ImportCleanupResult | null>(null);
  const [cleanupUsed, setCleanupUsed] = useState(false);

  const reset = useCallback(() => {
    setTab("file"); setFile(null); setText(""); setUrl(""); setSource(null); setPreview(null); setTitle(""); setMarkdown("");
    setRole("sop"); setJobs(["copilot"]); setCleanup(null); setCleanupUsed(false);
  }, []);
  const close = (o: boolean) => { if (!o) reset(); onOpenChange(o); };

  const pick = (f: File | null | undefined) => {
    if (!f) return;
    if (f.size > MAX_MB * 1024 * 1024) { toast.error(`That file is larger than ${MAX_MB} MB.`); return; }
    setFile(f);
  };

  const previewMut = useMutation({
    mutationFn: (s: ImportSourceInput) => docsApi.importPreview(s).then((p) => ({ p, s })),
    onSuccess: ({ p, s }) => {
      setSource(s); setPreview(p); setTitle(p.suggested_title); setMarkdown(p.markdown);
      setRole(p.suggested_role);
      setJobs(p.default_jobs); setCleanup(null); setCleanupUsed(false);
    },
  });

  const cleanupMut = useMutation({
    mutationFn: () => docsApi.importCleanup(markdown),
    onSuccess: (r) => { setCleanup(r); if (!r.accepted) toast.message(r.warnings[0] ?? "The cleanup was not applied."); },
    onError: (e: Error) => { if (!isCreditsExhaustedMessage(e.message)) toast.error(e.message || "The cleanup could not run."); }, // out of credits: the shared toast already says so
  });

  const commit = useMutation({
    mutationFn: () => docsApi.importCommit(source!, { title: title.trim() || preview?.suggested_title, markdown, doc_role: role, ai_jobs: jobs, folder_id: folderId, ai_cleanup_used: cleanupUsed }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: queryKeys.docs.tree(workspaceId) });
      toast.success("Imported. Check which AI should read it.");
      reset();
      onOpenChange(false);
      navigate(`/docs/${r.doc.id}`, { state: { openAiUse: true } });
    },
  });

  const canPreview = tab === "file" ? !!file : tab === "paste" ? text.trim().length > 0 : /^https:\/\//i.test(url.trim());
  const startPreview = () => {
    if (!canPreview || previewMut.isPending) return;
    previewMut.mutate(tab === "file" ? { kind: "file", file: file! } : tab === "paste" ? { kind: "paste", text } : { kind: "url", url: url.trim() });
  };
  const toggleJob = (job: AiJob, on: boolean) => setJobs((j) => (on ? [...j.filter((x) => x !== job), job] : j.filter((x) => x !== job)));
  const cleanState = cleanupState(markdown);
  const partsSummary = cleanup ? cleanupPartsSummary(cleanup) : null;
  const cleanDiffLines = cleanup?.accepted ? cleanup.diff.filter((l) => l.op !== "same") : [];

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="flex max-h-[92svh] w-[calc(100vw-1.5rem)] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="space-y-1 border-b p-5 pr-12 text-left">
          <DialogTitle>{preview ? "Check the import" : "Import an SOP"}</DialogTitle>
          <DialogDescription>
            {preview ? "This is what will become a doc. Nothing is saved until you confirm." : "Bring in a PDF, a Word file, Markdown, text or a web page. You check it before anything is saved."}
          </DialogDescription>
        </DialogHeader>

        {!preview ? (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="file">Upload file</TabsTrigger>
                <TabsTrigger value="paste">Paste text</TabsTrigger>
                <TabsTrigger value="url">Link</TabsTrigger>
              </TabsList>

              <TabsContent value="file" className="mt-4">
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="Choose a file to import, or drop it here"
                  onClick={() => fileInput.current?.click()}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.current?.click(); } }}
                  onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files?.[0]); }}
                  className={cn("flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring", dragging && "border-primary bg-primary/5")}
                  data-testid="import-dropzone"
                >
                  <FileUpIcon className="size-8 text-muted-foreground" />
                  {file ? (
                    <>
                      <p className="max-w-full truncate text-sm font-medium">{file.name}</p>
                      <p className="text-xs text-muted-foreground">{formatBytes(file.size)}. Click to choose another.</p>
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-medium">Drop a file here, or press Enter to choose one</p>
                      <p className="text-xs text-muted-foreground">PDF, DOCX, Markdown or text, up to {MAX_MB} MB. Scanned PDFs are not supported yet.</p>
                    </>
                  )}
                  <input ref={fileInput} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
                </div>
              </TabsContent>

              <TabsContent value="paste" className="mt-4 space-y-2">
                <Label htmlFor="import-paste">Paste the text</Label>
                <Textarea id="import-paste" value={text} onChange={(e) => setText(e.target.value)} rows={10} placeholder="Paste your SOP here. Headings, lists and tables are kept." className="font-mono text-sm" />
              </TabsContent>

              <TabsContent value="url" className="mt-4 space-y-2">
                <Label htmlFor="import-url">Link to a public page or PDF</Label>
                <Input id="import-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/our-process" inputMode="url" onKeyDown={(e) => { if (e.key === "Enter") startPreview(); }} />
                <p className="text-xs text-muted-foreground">Only https links to public web pages, PDFs and text files. Pages behind a login cannot be imported.</p>
              </TabsContent>
            </Tabs>

            {previewMut.isError && (
              <Alert variant="destructive" role="alert">
                <AlertTriangleIcon className="size-4" />
                <AlertTitle>Could not read this</AlertTitle>
                <AlertDescription>{(previewMut.error as Error).message}</AlertDescription>
              </Alert>
            )}
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <Badge variant="secondary">{preview.source_type.toUpperCase()}</Badge>
              <span className="truncate">{preview.file_name ?? preview.source_url ?? "Pasted text"}</span>
              <span>{formatBytes(preview.size_bytes)}</span>
              {preview.stats.pages != null && <span>{preview.stats.pages} page{preview.stats.pages === 1 ? "" : "s"}</span>}
              <span>{preview.stats.tables} table{preview.stats.tables === 1 ? "" : "s"}</span>
              {preview.stats.images_skipped > 0 && <span>{preview.stats.images_skipped} image{preview.stats.images_skipped === 1 ? "" : "s"} skipped</span>}
            </div>

            {preview.warnings.length > 0 && (
              <Alert data-testid="import-warnings">
                <AlertTriangleIcon className="size-4" />
                <AlertTitle>Check these</AlertTitle>
                <AlertDescription><ul className="list-disc space-y-0.5 pl-4">{preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription>
              </Alert>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="import-title">Title</Label>
                <Input id="import-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={255} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="import-role">Role</Label>
                <Select value={role ?? "__none"} onValueChange={(v) => setRole(v === "__none" ? null : (v as DocRole))}>
                  <SelectTrigger id="import-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No role</SelectItem>
                    {DOC_ROLES.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}{r === preview.suggested_role ? " (suggested)" : ""}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Which AI may read it</legend>
              <p className="text-xs text-muted-foreground">New imports start with Pluto only, so nothing reaches a lead by accident. You can change this later in the doc.</p>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {AI_JOBS.map((job) => {
                  const on = jobs.includes(job);
                  const locked = isLeadFacing(job) && !isAdmin;
                  const hinted = preview.hinted_jobs.includes(job);
                  return (
                    <label key={job} title={JOB_HINT[job]} className={cn("flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm", on && "border-primary bg-primary/5", locked && "cursor-not-allowed opacity-60")}>
                      <Checkbox checked={on} disabled={locked} onCheckedChange={(v) => toggleJob(job, !!v)} />
                      <span className="min-w-0 flex-1 truncate">{JOB_LABEL[job]}</span>
                      {hinted && !on && <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">Mentioned</Badge>}
                      {locked && <LockIcon className="size-3.5 text-muted-foreground" aria-label="Admins and owners only" />}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="import-md">Converted text</Label>
                <Button type="button" variant="outline" size="sm" onClick={() => cleanupMut.mutate()} disabled={cleanupMut.isPending || !markdown.trim() || cleanState.overMax}>
                  {cleanupMut.isPending ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />} {cleanupMut.isPending ? "Tidying..." : "Tidy structure with AI"}
                </Button>
              </div>
              <Textarea id="import-md" value={markdown} onChange={(e) => { setMarkdown(e.target.value); setCleanup(null); }} rows={12} className="font-mono text-xs" spellCheck={false} />
              <p className="text-xs text-muted-foreground">You can edit this before importing. The AI tidy only fixes headings and sections and never changes the words. A long document is tidied in parts, and a part the AI cannot tidy safely stays as it was.</p>
              {cleanState.overMax && <p className="text-xs text-destructive" data-testid="cleanup-too-long">{cleanupOverMaxMessage}</p>}
              {cleanupMut.isPending && <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status" data-testid="cleanup-progress"><Loader2Icon className="size-3 animate-spin" /> {cleanupProgressMessage(cleanState.long)}</p>}
            </div>

            {cleanup && (
              <div className="space-y-2 rounded-lg border p-3" data-testid="cleanup-diff" role="status">
                {cleanup.accepted && cleanDiffLines.length > 0 ? (
                  <>
                    <p className="text-sm font-medium">The AI suggests {cleanup.changed_lines} line change{cleanup.changed_lines === 1 ? "" : "s"}.</p>
                    {partsSummary && <p className="text-xs text-muted-foreground">{partsSummary}</p>}
                    {cleanup.warnings.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground" data-testid="cleanup-warnings">
                        {cleanup.warnings.map((w, i) => <li key={i}>{w}</li>)}
                      </ul>
                    )}
                    <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs">
                      {cleanup.diff.map((l, i) => (
                        <div key={i} className={cn(l.op === "add" && "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300", l.op === "del" && "bg-red-500/15 text-red-800 line-through dark:text-red-300", l.op === "same" && "text-muted-foreground")}>
                          {l.op === "add" ? "+ " : l.op === "del" ? "- " : "  "}{l.text}
                        </div>
                      ))}
                    </pre>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => { setMarkdown(cleanup.markdown); setCleanupUsed(true); setCleanup(null); }}><CheckIcon /> Use this</Button>
                      <Button size="sm" variant="outline" onClick={() => setCleanup(null)}><XIcon /> Keep mine</Button>
                    </div>
                  </>
                ) : (
                  cleanup.warnings.length > 1 ? (
                    <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground" data-testid="cleanup-warnings">
                      {cleanup.warnings.map((w, i) => <li key={i}>{w}</li>)}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">{cleanup.warnings[0] ?? "Nothing to change."}</p>
                  )
                )}
              </div>
            )}

            {commit.isError && (
              <Alert variant="destructive" role="alert">
                <AlertTriangleIcon className="size-4" />
                <AlertTitle>Could not import</AlertTitle>
                <AlertDescription>{(commit.error as Error).message}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 border-t p-4 sm:justify-between">
          {preview ? (
            <>
              <Button variant="outline" onClick={() => { setPreview(null); setCleanup(null); }}>Back</Button>
              <Button onClick={() => commit.mutate()} disabled={commit.isPending || !markdown.trim()}>
                {commit.isPending && <Loader2Icon className="animate-spin" />} Import as doc
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
              <Button onClick={startPreview} disabled={!canPreview || previewMut.isPending}>
                {previewMut.isPending && <Loader2Icon className="animate-spin" />} {previewMut.isPending ? "Reading..." : "Preview"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
