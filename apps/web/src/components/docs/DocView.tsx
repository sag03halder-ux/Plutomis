"use client";

/**
 * One doc: icon, title, the editor, backlinks, plus the side panels for version history and suggestions.
 * Saving is automatic (see useDocAutosave). The editor is remounted (new key) whenever content comes from the
 * server instead of the keyboard: a restore, an accepted suggestion, or "load the latest" after a conflict.
 */

import { AiCreatedBadge } from "@/components/copilot/AiCreatedBadge";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangleIcon, ArchiveIcon, ArchiveRestoreIcon, BotIcon, CheckIcon, ChevronRightIcon, CircleAlertIcon, CopyIcon, DownloadIcon,
  EyeOffIcon, FileQuestionIcon, HistoryIcon, Loader2Icon, MoreHorizontalIcon, SaveIcon, SparklesIcon, Trash2Icon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import { docsApi, type DocDetail, type DocNode, type DocTree } from "@/lib/api/docs-api";
import { docDetailQueryOptions, docSuggestionsEnabled } from "@/lib/docs/doc-query";
import { applyRefInfo, stripLeadingTitleHeading } from "@/lib/docs/doc-json";
import { queryKeys } from "@/lib/query";
import { ROLE_LABEL } from "@/lib/docs-ai";
import { isMac, useShortcuts } from "@/lib/shortcuts";
import { liveAllowedByBuild, noteLiveSupported, prefetchLive, shouldPrefetchLive, useLiveDoc } from "@/hooks/useLiveDoc";
import { AiUseSheet } from "./AiUseSheet";
import { Backlinks } from "./Backlinks";
import { DocEditor } from "./DocEditor";
import { HistorySheet } from "./HistorySheet";
import { IconPicker } from "./IconPicker";
import { ConnectionChip, FallbackNotice, LargeDocNotice, LiveBadge, LiveBanner, PresenceStack } from "./LiveStatus";
import { DOC_MAX_BYTES, formatBytes } from "@/lib/docs/size";
import { SuggestionsSheet } from "./SuggestionsSheet";
import { useDocAutosave, type SaveStatus } from "./useDocAutosave";

function SaveIndicator({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  return (
    <span className="flex items-center gap-1.5 text-sm text-muted-foreground" role="status" aria-live="polite">
      {status === "saving" && <><Loader2Icon className="size-3.5 animate-spin" /> Saving...</>}
      {status === "saved" && <><CheckIcon className="size-3.5" /> Saved</>}
      {status === "dirty" && "Unsaved changes"}
      {status === "conflict" && <span className="text-amber-600 dark:text-amber-400">Needs your attention</span>}
      {status === "error" && (
        <>
          <CircleAlertIcon className="size-3.5 text-destructive" /> <span className="text-destructive">Not saved</span>
          <button type="button" className="text-foreground underline underline-offset-2" onClick={onRetry}>Retry</button>
        </>
      )}
    </span>
  );
}

function LoadedDoc({ initial, reload }: { initial: DocDetail; reload: () => Promise<void> }) {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const meta = initial.doc;
  const canEdit = meta.can_edit;
  const versionNow = useRef(meta.version);
  // an imported SOP starts with a heading that repeats the title shown above the editor: leave it out of the body
  const content = useMemo(() => applyRefInfo(stripLeadingTitleHeading(meta.content_json, meta.title), initial.refs), [meta.content_json, meta.title, initial.refs]);

  // Live co-editing (migration 63) when the server and this build allow it; otherwise, and whenever it cannot start, the autosave editor.
  const liveWanted = !!meta.live_enabled && liveAllowedByBuild() && !meta.archived_at;
  if (meta.live_enabled) noteLiveSupported();
  const [fellBack, setFellBack] = useState(false);
  const liveMode = liveWanted && !fellBack;
  const live = useLiveDoc(meta.id, liveMode);
  useEffect(() => {
    if (!liveMode || live.hasSynced) return;
    if (live.status === "failed" && (live.failure === "disabled" || live.failure === "unreachable" || live.failure === "not_convertible")) { setFellBack(true); return; }
    // a socket that never gets in sync (a proxy that stalls the upgrade) must not leave the doc unusable
    const t = setTimeout(() => setFellBack(true), 10_000);
    return () => clearTimeout(t);
  }, [liveMode, live.hasSynced, live.status, live.failure]);

  // the size the server measured when the doc was opened, plus what has been exchanged since (about: deletions are not subtracted)
  const sizeBytes = (meta.size_bytes ?? 0) + (liveMode ? live.bytesSinceOpen : 0);
  const auto = useDocAutosave(meta.id, meta.version, canEdit && !liveMode, (v) => { versionNow.current = v; });
  const [title, setTitle] = useState(meta.title);
  const [icon, setIcon] = useState(meta.icon);
  const [agentVisible, setAgentVisible] = useState(meta.agent_visible);
  const [visibility, setVisibility] = useState(meta.visibility);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  // after an import the AI use panel opens so the person chooses which AI reads the new doc
  const location = useLocation();
  const [aiUseOpen, setAiUseOpen] = useState(() => !!(location.state as { openAiUse?: boolean } | null)?.openAiUse);
  const aiJobCount = (qc.getQueriesData<DocTree & { success: true }>({ queryKey: queryKeys.docs.tree(workspaceId) })[0]?.[1]?.docs.find((d) => d.id === meta.id)?.ai_jobs ?? meta.ai_jobs ?? []).length;
  const aiRole = qc.getQueriesData<DocTree & { success: true }>({ queryKey: queryKeys.docs.tree(workspaceId) })[0]?.[1]?.docs.find((d) => d.id === meta.id)?.doc_role ?? meta.doc_role ?? null;
  const [confirmDelete, setConfirmDelete] = useState(false);

  const tree = qc.getQueriesData<DocTree & { success: true }>({ queryKey: queryKeys.docs.tree(workspaceId) })[0]?.[1];
  const folderPath = useMemo(() => {
    const path: string[] = [];
    let cur = tree?.folders.find((f) => f.id === meta.folder_id);
    while (cur && path.length < 10) {
      path.unshift(cur.name);
      cur = tree?.folders.find((f) => f.id === cur!.parent_id);
    }
    return path;
  }, [tree, meta.folder_id]);

  const suggestionCount = useQuery({
    queryKey: queryKeys.docs.suggestions(workspaceId, meta.id),
    queryFn: () => docsApi.suggestions(meta.id).then((r) => r.suggestions),
    refetchInterval: 30_000,
    enabled: docSuggestionsEnabled(workspaceId, meta.id),
    select: (rows) => rows.filter((s) => s.status === "open").length,
  });

  const patchTree = useCallback(
    (change: { title?: string; icon?: string | null; archived_at?: string | null }) => {
      qc.setQueriesData<DocTree & { success: true }>({ queryKey: queryKeys.docs.tree(workspaceId) }, (old) =>
        old ? { ...old, docs: old.docs.map((d) => (d.id === meta.id ? { ...d, ...change } : d)) } : old,
      );
    },
    [qc, workspaceId, meta.id],
  );
  const refreshTree = () => void qc.invalidateQueries({ queryKey: queryKeys.docs.tree(workspaceId) });

  const saveVersionNow = useCallback(async () => {
    if (!canEdit) return;
    if (!(await auto.flush())) {
      toast.error("Could not save your latest changes, so no version was made");
      return;
    }
    try {
      await docsApi.saveVersion(meta.id);
      toast.success("Version saved");
      void qc.invalidateQueries({ queryKey: queryKeys.docs.versions(workspaceId, meta.id) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the version");
    }
  }, [auto, canEdit, meta.id, qc, workspaceId]);

  // Cmd/Ctrl+S saves a named point in the history. The page already autosaves, so this is the "keep this" action.
  useShortcuts([{ keys: "mod+s", allowInInput: true, handler: () => void saveVersionNow() }]);

  const run = async (label: string, fn: () => Promise<unknown>, done?: () => void) => {
    try {
      await fn();
      done?.();
    } catch (e) {
      toast.error(e instanceof ApiError || e instanceof Error ? e.message : `Could not ${label}`);
    }
  };

  // live mode: the text is in the shared doc, the title is its own field saved on its own (no version, last write wins)
  const titleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTitle = useRef<string | null>(null);
  const flushTitle = useCallback(() => {
    if (titleTimer.current) clearTimeout(titleTimer.current);
    titleTimer.current = null;
    const value = pendingTitle.current;
    pendingTitle.current = null;
    if (value !== null) void docsApi.patch(meta.id, { title: value }).catch((e) => toast.error(e instanceof Error ? e.message : "Could not save the title"));
  }, [meta.id]);
  useEffect(() => flushTitle, [flushTitle]);

  const onTitle = (value: string) => {
    setTitle(value);
    if (liveMode) {
      pendingTitle.current = value;
      if (titleTimer.current) clearTimeout(titleTimer.current);
      titleTimer.current = setTimeout(flushTitle, 800);
    } else {
      auto.queueTitle(value);
    }
    patchTree({ title: value });
  };

  const onExport = () =>
    run("export this doc", async () => {
      const { filename, text } = await docsApi.exportMarkdown(meta.id);
      const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    });

  const onDuplicate = () =>
    run("duplicate this doc", async () => {
      await auto.flush();
      const { doc } = await docsApi.duplicate(meta.id);
      refreshTree();
      toast.success("Copy created");
      navigate(`/docs/${doc.id}`);
    });

  const onArchive = (archived: boolean) =>
    run("archive this doc", async () => {
      await auto.flush();
      await docsApi.archive(meta.id, archived);
      refreshTree();
      if (archived) {
        toast.success("Archived. Show archived docs in the sidebar to bring it back.");
        navigate("/docs");
      } else {
        await reload();
      }
    });

  const onDelete = () =>
    run("delete this doc", async () => {
      await docsApi.remove(meta.id);
      refreshTree();
      toast.success("Doc deleted");
      navigate("/docs");
    });

  const archived = !!meta.archived_at;

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {/* Top bar */}
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-3 border-b bg-background/95 px-4 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-6">
        <Button asChild variant="ghost" size="sm" className="md:hidden"><Link to="/docs">Docs</Link></Button>
        <nav aria-label="Location" className="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted-foreground">
          <span className="shrink-0">Docs</span>
          {folderPath.map((name, i) => (
            <span key={i} className="flex min-w-0 items-center gap-1"><ChevronRightIcon className="size-3.5 shrink-0" /><span className="truncate">{name}</span></span>
          ))}
          <ChevronRightIcon className="size-3.5 shrink-0" />
          <span className="truncate font-medium text-foreground">{title || "Untitled"}</span>
          <AiCreatedBadge type="doc" id={meta.id} className="ml-2" />
          {liveMode && <span className="ml-1.5 shrink-0"><LiveBadge status={live.status} /></span>}
        </nav>
        {liveMode && live.status !== "failed" && <PresenceStack users={live.users} />}
        {liveMode ? <ConnectionChip status={live.status} /> : <SaveIndicator status={canEdit ? auto.status : "saved"} onRetry={() => void auto.flush()} />}
        <div className="flex items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={() => setAiUseOpen(true)} aria-label={`AI use: ${aiRole ? ROLE_LABEL[aiRole] + ", " : ""}${aiJobCount} job${aiJobCount === 1 ? "" : "s"}`} data-testid="ai-use-button">
            <SparklesIcon /> AI use
            <Badge variant={aiJobCount > 0 ? "default" : "secondary"} className="ml-1 px-1.5 py-0">{aiRole ? ROLE_LABEL[aiRole] : aiJobCount > 0 ? `${aiJobCount} on` : "Off"}</Badge>
          </Button>
          <Button variant="outline" size="sm" onClick={() => setSuggestionsOpen(true)}>
            <SparklesIcon /> Suggestions
            {(suggestionCount.data ?? 0) > 0 && <Badge className="ml-1 px-1.5 py-0">{suggestionCount.data}</Badge>}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}><HistoryIcon /> History</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label="More actions"><MoreHorizontalIcon /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground" data-testid="doc-size">
                Size about {formatBytes(sizeBytes)} of {formatBytes(DOC_MAX_BYTES)}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {canEdit && (
                <DropdownMenuItem onSelect={() => void saveVersionNow()}>
                  <SaveIcon /> Save version
                  <DropdownMenuShortcut><Kbd>{isMac() ? "⌘" : "Ctrl"}</Kbd> <Kbd>S</Kbd></DropdownMenuShortcut>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setAiUseOpen(true)}><SparklesIcon /> AI use</DropdownMenuItem>
              {canEdit && <DropdownMenuItem onSelect={() => void onDuplicate()}><CopyIcon /> Duplicate</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => void onExport()}><DownloadIcon /> Export as Markdown</DropdownMenuItem>
              {canEdit && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem
                    checked={agentVisible}
                    onCheckedChange={(v) => {
                      setAgentVisible(!!v);
                      void run("change this", () => docsApi.patch(meta.id, { agent_visible: !!v }));
                    }}
                  >
                    <BotIcon className="mr-2 size-4" /> Agent can read this
                  </DropdownMenuCheckboxItem>
                  {user?.id === meta.created_by && (
                    <DropdownMenuCheckboxItem
                      checked={visibility === "private"}
                      onCheckedChange={(v) => {
                        const next = v ? "private" : "workspace";
                        setVisibility(next);
                        void run("change this", () => docsApi.patch(meta.id, { visibility: next }), refreshTree);
                      }}
                    >
                      <EyeOffIcon className="mr-2 size-4" /> Only visible to me
                    </DropdownMenuCheckboxItem>
                  )}
                </>
              )}
              {meta.can_delete && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void onArchive(!archived)}>
                    {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />} {archived ? "Restore from archive" : "Archive"}
                  </DropdownMenuItem>
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setConfirmDelete(true)}>
                    <Trash2Icon /> Delete
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Body */}
      <div className="mx-auto w-full max-w-3xl flex-1 space-y-8 px-4 py-8 sm:px-6">
        {auto.conflict && (
          <Alert>
            <AlertTriangleIcon className="size-4" />
            <AlertTitle>This doc was changed while you were editing</AlertTitle>
            <AlertDescription className="space-y-3">
              <p>Someone saved a newer version. Your latest changes are not saved yet. Keep your text to replace theirs, or load theirs and drop your latest changes.</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void auto.keepMine()}>Keep my version</Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    auto.discardMine();
                    void reload();
                  }}
                >
                  Load the latest
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
        {archived && (
          <Alert>
            <ArchiveIcon className="size-4" />
            <AlertTitle>This doc is archived</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>It is read only and hidden from the sidebar.</span>
              {meta.can_delete && <Button size="sm" variant="outline" onClick={() => void onArchive(false)}>Restore from archive</Button>}
            </AlertDescription>
          </Alert>
        )}
        <LargeDocNotice bytes={sizeBytes} />
        {liveMode && <LiveBanner status={live.status} failure={live.failure} unsynced={live.unsavedWork} />}
        {liveWanted && fellBack && <FallbackNotice detail={live.provider?.failureDetail ?? null} />}
        {!canEdit && !archived && !liveMode && <p className="text-sm text-muted-foreground">You can read this doc but not change it.</p>}

        <header className="space-y-2">
          <IconPicker
            value={icon}
            disabled={!canEdit}
            onChange={(next) => {
              setIcon(next);
              patchTree({ icon: next });
              void run("change the icon", () => docsApi.patch(meta.id, { icon: next }));
            }}
          />
          <input
            value={title}
            onChange={(e) => onTitle(e.target.value)}
            readOnly={!canEdit || (liveMode && live.mode === "view")}
            maxLength={255}
            placeholder="Untitled"
            aria-label="Title"
            className="w-full bg-transparent text-3xl font-semibold tracking-tight outline-none placeholder:text-muted-foreground/60"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                document.querySelector<HTMLElement>(".doc-editor .ProseMirror")?.focus();
              }
            }}
          />
        </header>

        {liveMode ? (
          live.hasSynced && live.ydoc && live.provider ? (
            <DocEditor
              initialContent={content}
              editable={canEdit && !archived && live.mode === "edit" && live.status !== "failed"}
              onChange={() => {}}
              live={{ ydoc: live.ydoc, provider: live.provider, user: { name: live.user?.name ?? "You" } }}
            />
          ) : (
            <div className="space-y-3" aria-busy="true" aria-label="Opening the live doc" data-testid="live-loading">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          )
        ) : (
          <DocEditor initialContent={content} editable={canEdit && !archived} onChange={(json: DocNode) => auto.queueContent(json)} />
        )}

        <div className="border-t pt-6">
          <Backlinks items={initial.backlinks} />
        </div>
      </div>

      <HistorySheet
        docId={meta.id}
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        canEdit={canEdit && !archived}
        flush={auto.flush}
        currentVersion={() => versionNow.current}
        onRestored={() => {
          setHistoryOpen(false);
          // live: the restored text arrives through the shared doc like any other change, no reload
          if (!liveMode) void reload();
        }}
      />
      <AiUseSheet docId={meta.id} open={aiUseOpen} onOpenChange={setAiUseOpen} canEdit={canEdit && !archived} />
      <SuggestionsSheet
        docId={meta.id}
        open={suggestionsOpen}
        onOpenChange={setSuggestionsOpen}
        canEdit={canEdit && !archived}
        flush={auto.flush}
        onApplied={() => {
          setSuggestionsOpen(false);
          if (!liveMode) void reload();
        }}
      />

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this doc?</AlertDialogTitle>
            <AlertDialogDescription>"{title || "Untitled"}" will be removed for everyone in this workspace. Mentions of it in other docs will show as unavailable.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => void onDelete()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function DocSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-6 py-10" aria-busy="true" aria-label="Loading doc">
      <Skeleton className="size-14 rounded-lg" />
      <Skeleton className="h-9 w-2/3" />
      <div className="space-y-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    </div>
  );
}

export function DocView({ id }: { id: string }) {
  const { workspaceId } = useWorkspace();
  // once one doc has shown that live editing is on, the next one fetches the live chunks while its own content loads
  useEffect(() => { if (shouldPrefetchLive()) prefetchLive(); }, [id]);
  const navigate = useNavigate();
  const [current, setCurrent] = useState<{ id: string; detail: DocDetail; key: number } | null>(null);

  const first = useQuery(docDetailQueryOptions(workspaceId, id));

  const reload = useCallback(async () => {
    try {
      const fresh = await docsApi.get(id);
      setCurrent((c) => ({ id, detail: fresh, key: (c?.key ?? 0) + 1 }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not reload the doc");
    }
  }, [id]);

  // no workspace yet: the query is idle, so show the skeleton instead of an error
  if (!workspaceId || first.isLoading) return <div className="flex-1"><DocSkeleton /></div>;
  if (first.isError) {
    const missing = first.error instanceof ApiError && first.error.status === 404;
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon"><FileQuestionIcon /></EmptyMedia>
            <EmptyTitle>{missing ? "Doc not found" : "Could not open this doc"}</EmptyTitle>
            <EmptyDescription>{missing ? "It may have been deleted, or you may not have access to it." : "Something went wrong while loading it."}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {missing ? <Button onClick={() => navigate("/docs")}>Back to Docs</Button> : <Button variant="outline" onClick={() => void first.refetch()}>Try again</Button>}
          </EmptyContent>
        </Empty>
      </div>
    );
  }
  const detail = current && current.id === id ? current.detail : first.data!;
  const key = current && current.id === id ? current.key : 0;
  return <LoadedDoc key={`${id}:${key}`} initial={detail} reload={reload} />;
}

