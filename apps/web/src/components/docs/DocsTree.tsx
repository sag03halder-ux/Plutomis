"use client";

/**
 * The left tree of Docs: folders (nested) and docs. Drag a doc or folder onto a folder, or onto "Docs" at the
 * top, to move it. New doc and new folder sit in the header. Moves are optimistic and rolled back on an error.
 */

import { useMemo, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { DndContext, PointerSensor, KeyboardSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArchiveIcon, ChevronRightIcon, FilePlusIcon, FileTextIcon, FileUpIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon, ListFilterIcon, MoreHorizontalIcon,
  PencilIcon, SearchIcon, SparklesIcon, Trash2Icon, XIcon,
} from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { docsApi, type DocFolder, type DocListItem, type DocTree } from "@/lib/api/docs-api";
import { AI_JOBS, DOC_ROLES, JOB_LABEL, ROLE_LABEL, aiFilterActive, emptyAiFilter, matchesAiFilter, type DocAiFilter, type DocRole } from "@/lib/docs-ai";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";
import { SopHealthStrip } from "@/components/brain-check/SopHealthStrip";
import { LearningStrip } from "@/components/learning/LearningStrip";

type TreeData = DocTree & { success: true };

interface FolderNode {
  folder: DocFolder;
  folders: FolderNode[];
  docs: DocListItem[];
}

export function buildTree(data: DocTree, filter: string, aiFilter: DocAiFilter = emptyAiFilter()) {
  const q = filter.trim().toLowerCase();
  const filtering = !!q || aiFilterActive(aiFilter);
  const matchesDoc = (d: DocListItem) => (!q || (d.title || "Untitled").toLowerCase().includes(q)) && matchesAiFilter(d, aiFilter);
  const byParent = new Map<string | null, DocFolder[]>();
  for (const f of data.folders) byParent.set(f.parent_id, [...(byParent.get(f.parent_id) ?? []), f]);
  const docsIn = new Map<string | null, DocListItem[]>();
  for (const d of data.docs) docsIn.set(d.folder_id, [...(docsIn.get(d.folder_id) ?? []), d]);
  const make = (folder: DocFolder, depth: number): FolderNode | null => {
    if (depth > 10) return null;
    const folders = (byParent.get(folder.id) ?? []).map((f) => make(f, depth + 1)).filter((n): n is FolderNode => !!n);
    const docs = (docsIn.get(folder.id) ?? []).filter(matchesDoc);
    if (filtering && folders.length === 0 && docs.length === 0) return null;
    return { folder, folders, docs };
  };
  return {
    folders: (byParent.get(null) ?? []).map((f) => make(f, 0)).filter((n): n is FolderNode => !!n),
    docs: (docsIn.get(null) ?? []).filter(matchesDoc),
  };
}

/** Ids of a folder and everything below it, so a folder cannot be dropped into itself. */
function descendantIds(folders: DocFolder[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

function DocRow({ doc, depth, menu }: { doc: DocListItem; depth: number; menu: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `doc:${doc.id}` });
  return (
    <div ref={setNodeRef} className={cn("group relative", isDragging && "opacity-40")}>
      <NavLink
        to={`/docs/${doc.id}`}
        {...attributes}
        {...listeners}
        style={{ paddingLeft: 8 + depth * 14 }}
        className={({ isActive }) =>
          cn(
            "flex min-h-8 items-center gap-2 rounded-md py-1 pr-8 text-sm transition-colors hover:bg-accent hover:text-accent-foreground",
            isActive ? "bg-accent font-medium text-accent-foreground" : "text-foreground/90",
            doc.archived_at && "text-muted-foreground",
          )
        }
      >
        <span className="flex size-5 shrink-0 items-center justify-center text-sm leading-none">{doc.icon ?? <FileTextIcon className="size-4 text-muted-foreground" />}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{doc.title || "Untitled"}</span>
          {(doc.doc_role || (doc.ai_jobs?.length ?? 0) > 0) && (
            <span className="flex items-center gap-1.5 text-[10px] font-medium leading-3 text-primary">
              {doc.doc_role && <span className="rounded bg-primary/10 px-1 py-px" data-testid="doc-role-badge">{ROLE_LABEL[doc.doc_role]}</span>}
              {(doc.ai_jobs?.length ?? 0) > 0 && (
                <span className="flex items-center gap-0.5" title={`Read by: ${doc.ai_jobs!.map((j) => JOB_LABEL[j]).join(", ")}`} data-testid="doc-jobs-badge">
                  <SparklesIcon className="size-3" aria-hidden /><span className="sr-only">Read by AI: {doc.ai_jobs!.map((j) => JOB_LABEL[j]).join(", ")}</span>{doc.ai_jobs!.length === 1 ? "1 job" : `${doc.ai_jobs!.length} jobs`}
                </span>
              )}
            </span>
          )}
        </span>
      </NavLink>
      <div className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">{menu}</div>
    </div>
  );
}

function FolderRow({
  node, depth, open, onToggle, menu, children,
}: { node: FolderNode; depth: number; open: boolean; onToggle: () => void; menu: React.ReactNode; children: React.ReactNode }) {
  const drag = useDraggable({ id: `folder:${node.folder.id}` });
  const drop = useDroppable({ id: `folder:${node.folder.id}` });
  return (
    <div ref={drag.setNodeRef} className={cn(drag.isDragging && "opacity-40")}>
      <div ref={drop.setNodeRef} className={cn("group relative rounded-md", drop.isOver && "bg-primary/10 ring-1 ring-primary")}>
        <button
          type="button"
          {...drag.attributes}
          {...drag.listeners}
          onClick={onToggle}
          aria-expanded={open}
          style={{ paddingLeft: 8 + depth * 14 }}
          className="flex h-8 w-full items-center gap-2 rounded-md pr-8 text-left text-sm font-medium text-foreground/90 transition-colors hover:bg-accent"
        >
          <ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          {open ? <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" /> : <FolderIcon className="size-4 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 flex-1 truncate">{node.folder.name}</span>
        </button>
        <div className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">{menu}</div>
      </div>
      {open && children}
    </div>
  );
}

function RowMenu({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-6" aria-label={label} onPointerDown={(e) => e.stopPropagation()}><MoreHorizontalIcon className="!size-3.5" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Role and AI job filters of the list: one button with the choices, and the active ones as removable chips. */
function AiFilterBar({ value, onChange }: { value: DocAiFilter; onChange: (f: DocAiFilter) => void }) {
  const active = aiFilterActive(value);
  const toggleJob = (job: (typeof AI_JOBS)[number], on: boolean) => onChange({ ...value, jobs: on ? [...value.jobs, job] : value.jobs.filter((j) => j !== job) });
  return (
    <div className="space-y-1.5 px-3 pb-2">
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 w-full justify-start gap-2 font-normal" aria-label="Filter by role and AI use" data-testid="ai-filter-button">
            <ListFilterIcon /> <span className="flex-1 text-left">{active ? "Filtered by AI use" : "Filter by role and AI use"}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 space-y-3 p-3">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Role</p>
            <Select value={value.role ?? "__any"} onValueChange={(v) => onChange({ ...value, role: v === "__any" ? null : (v as DocRole), untagged: false })}>
              <SelectTrigger className="h-8" aria-label="Role"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__any">Any role</SelectItem>
                {DOC_ROLES.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <fieldset className="space-y-1">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">Read by</legend>
            {AI_JOBS.map((j) => (
              <label key={j} className="flex cursor-pointer items-center gap-2 py-0.5 text-sm">
                <Checkbox checked={value.jobs.includes(j)} onCheckedChange={(v) => onChange({ ...value, jobs: v ? [...value.jobs, j] : value.jobs.filter((x) => x !== j), untagged: false })} />
                {JOB_LABEL[j]}
              </label>
            ))}
          </fieldset>
          <label className="flex cursor-pointer items-center gap-2 border-t pt-2 text-sm">
            <Checkbox checked={value.untagged} onCheckedChange={(v) => onChange({ role: null, jobs: [], untagged: !!v })} />
            No role and no AI job
          </label>
          {active && <Button variant="ghost" size="sm" className="w-full" onClick={() => onChange(emptyAiFilter())}>Clear filters</Button>}
        </PopoverContent>
      </Popover>
      {active && (
        <ul className="flex flex-wrap gap-1" aria-label="Active AI filters">
          {value.untagged && <FilterChip label="Not tagged" onRemove={() => onChange(emptyAiFilter())} />}
          {value.role && <FilterChip label={ROLE_LABEL[value.role]} onRemove={() => onChange({ ...value, role: null })} />}
          {value.jobs.map((j) => <FilterChip key={j} label={JOB_LABEL[j]} onRemove={() => toggleJob(j, false)} />)}
        </ul>
      )}
    </div>
  );
}

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <li className="flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2 pr-1 text-xs text-primary">
      {label}
      <button type="button" aria-label={`Remove filter ${label}`} className="rounded-full p-0.5 hover:bg-primary/20" onClick={onRemove}><XIcon className="size-3" /></button>
    </li>
  );
}

export function DocsTree({ className, onImport }: { className?: string; onImport?: () => void }) {
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [filter, setFilter] = useState("");
  const [aiFilter, setAiFilter] = useState<DocAiFilter>(emptyAiFilter());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [nameDialog, setNameDialog] = useState<{ mode: "new" | "rename"; parentId?: string | null; folder?: DocFolder } | null>(null);
  const [name, setName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ kind: "doc" | "folder"; id: string; label: string } | null>(null);

  const key = queryKeys.docs.tree(workspaceId);
  const tree = useQuery({ queryKey: [...key, showArchived], queryFn: ({ signal }) => docsApi.tree(showArchived, signal), enabled: !!workspaceId });
  // The editor patches this cache (titles, icons) with setQueriesData; the observer hands the update back here.
  const cached = tree.data;

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const built = useMemo(() => (cached ? buildTree(cached, filter, aiFilter) : null), [cached, filter, aiFilter]);
  const searching = !!filter || aiFilterActive(aiFilter);
  const invalidate = () => void qc.invalidateQueries({ queryKey: key });

  const createDoc = useMutation({
    mutationFn: (folderId: string | null) => docsApi.create({ folder_id: folderId }),
    onSuccess: ({ doc }) => {
      invalidate();
      navigate(`/docs/${doc.id}`);
    },
    onError: (e: Error) => toast.error(e.message || "Could not create the doc"),
  });

  const saveName = useMutation({
    mutationFn: async () => {
      const value = name.trim();
      if (!value || !nameDialog) return;
      if (nameDialog.mode === "new") await docsApi.createFolder({ name: value, parent_id: nameDialog.parentId ?? null });
      else if (nameDialog.folder) await docsApi.updateFolder(nameDialog.folder.id, { name: value });
    },
    onSuccess: () => {
      setNameDialog(null);
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message || "Could not save the folder"),
  });

  const remove = useMutation({
    mutationFn: async (t: NonNullable<typeof deleteTarget>) => (t.kind === "doc" ? docsApi.remove(t.id) : docsApi.deleteFolder(t.id)),
    onSuccess: (_r, t) => {
      setDeleteTarget(null);
      invalidate();
      if (t.kind === "doc" && window.location.pathname.endsWith(t.id)) navigate("/docs");
    },
    onError: (e: Error) => toast.error(e.message || "Could not delete"),
  });

  const move = useMutation({
    mutationFn: async (m: { kind: "doc" | "folder"; id: string; to: string | null }) =>
      m.kind === "doc" ? docsApi.patch(m.id, { folder_id: m.to }) : docsApi.updateFolder(m.id, { parent_id: m.to }),
    onMutate: async (m) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<TreeData>([...key, showArchived]);
      qc.setQueryData<TreeData>([...key, showArchived], (old) =>
        old
          ? m.kind === "doc"
            ? { ...old, docs: old.docs.map((d) => (d.id === m.id ? { ...d, folder_id: m.to } : d)) }
            : { ...old, folders: old.folders.map((f) => (f.id === m.id ? { ...f, parent_id: m.to } : f)) }
          : old,
      );
      return { previous };
    },
    onError: (e: Error, _m, ctx) => {
      if (ctx?.previous) qc.setQueryData([...key, showArchived], ctx.previous);
      toast.error(e.message || "Could not move it");
    },
    onSettled: invalidate,
  });

  const onDragEnd = (event: DragEndEvent) => {
    if (!event.over || !cached) return;
    const [kind, id] = String(event.active.id).split(":") as ["doc" | "folder", string];
    const overId = String(event.over.id);
    const to = overId === "root" ? null : overId.replace(/^folder:/, "");
    if (kind === "folder" && to && descendantIds(cached.folders, id).has(to)) return;
    const current = kind === "doc" ? cached.docs.find((d) => d.id === id)?.folder_id : cached.folders.find((f) => f.id === id)?.parent_id;
    if ((current ?? null) === to) return;
    move.mutate({ kind, id, to });
  };

  const toggle = (id: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const rootDrop = useDroppable({ id: "root" });

  const renderNode = (node: FolderNode, depth: number): React.ReactNode => {
    const open = searching ? true : !collapsed.has(node.folder.id);
    return (
      <FolderRow
        key={node.folder.id}
        node={node}
        depth={depth}
        open={open}
        onToggle={() => toggle(node.folder.id)}
        menu={
          <RowMenu label={`Actions for ${node.folder.name}`}>
            <DropdownMenuItem onSelect={() => createDoc.mutate(node.folder.id)}><FilePlusIcon /> New doc here</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { setName(""); setNameDialog({ mode: "new", parentId: node.folder.id }); }}><FolderPlusIcon /> New folder here</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { setName(node.folder.name); setNameDialog({ mode: "rename", folder: node.folder }); }}><PencilIcon /> Rename</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteTarget({ kind: "folder", id: node.folder.id, label: node.folder.name })}><Trash2Icon /> Delete folder</DropdownMenuItem>
          </RowMenu>
        }
      >
        {node.folders.map((f) => renderNode(f, depth + 1))}
        {node.docs.map((d) => renderDoc(d, depth + 1))}
        {node.folders.length === 0 && node.docs.length === 0 && (
          <p className="py-1 text-xs text-muted-foreground" style={{ paddingLeft: 8 + (depth + 1) * 14 + 22 }}>Empty</p>
        )}
      </FolderRow>
    );
  };

  const renderDoc = (doc: DocListItem, depth: number) => (
    <DocRow
      key={doc.id}
      doc={doc}
      depth={depth}
      menu={
        <RowMenu label={`Actions for ${doc.title || "Untitled"}`}>
          <DropdownMenuItem onSelect={() => void docsApi.duplicate(doc.id).then(({ doc: d }) => { invalidate(); navigate(`/docs/${d.id}`); }).catch((e: Error) => toast.error(e.message))}>Duplicate</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void docsApi.archive(doc.id, !doc.archived_at).then(invalidate).catch((e: Error) => toast.error(e.message))}>
            <ArchiveIcon /> {doc.archived_at ? "Restore from archive" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteTarget({ kind: "doc", id: doc.id, label: doc.title || "Untitled" })}><Trash2Icon /> Delete</DropdownMenuItem>
        </RowMenu>
      }
    />
  );

  const empty = built && built.folders.length === 0 && built.docs.length === 0;

  return (
    <aside className={cn("flex min-h-0 flex-col", className)} aria-label="Docs">
      <div className="flex items-center gap-1.5 p-3">
        <h1 className="mr-auto px-1 text-sm font-semibold tracking-tight">Docs</h1>
        <Button variant="ghost" size="icon" className="size-8" aria-label="New folder" title="New folder" onClick={() => { setName(""); setNameDialog({ mode: "new", parentId: null }); }}><FolderPlusIcon /></Button>
        {onImport && <Button variant="ghost" size="icon" className="size-8" aria-label="Import SOP" title="Import SOP" onClick={onImport}><FileUpIcon /></Button>}
        <Button size="sm" onClick={() => createDoc.mutate(null)} disabled={createDoc.isPending}><FilePlusIcon /> New doc</Button>
      </div>
      <SopHealthStrip />
      <LearningStrip />
      <div className="relative px-3 pb-2">
        <SearchIcon className="pointer-events-none absolute left-5.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" style={{ left: 22 }} />
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter docs" aria-label="Filter docs" className="h-8 pl-8" />
      </div>
      <AiFilterBar value={aiFilter} onChange={setAiFilter} />

      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          <div ref={rootDrop.setNodeRef} className={cn("mb-1 flex h-7 items-center rounded-md px-2 text-xs font-medium uppercase tracking-wide text-muted-foreground", rootDrop.isOver && "bg-primary/10 text-primary ring-1 ring-primary")}>
            All docs
          </div>
          {tree.isLoading || (!built && !tree.isError) ? (
            <div className="space-y-1.5 px-1">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-7 w-full" />)}</div>
          ) : tree.isError ? (
            <div className="space-y-2 px-2 text-sm">
              <p className="text-destructive">Could not load your docs.</p>
              <Button variant="outline" size="sm" onClick={() => void tree.refetch()}>Try again</Button>
            </div>
          ) : empty ? (
            searching ? (
              <p className="px-2 py-4 text-sm text-muted-foreground">{filter ? `No docs match "${filter}"${aiFilterActive(aiFilter) ? " with these AI filters" : ""}.` : "No docs have this AI use."}</p>
            ) : (
              <Empty className="rounded-xl border border-dashed py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia>
                  <EmptyTitle>No docs yet</EmptyTitle>
                  <EmptyDescription>Write down your ICP, outreach playbooks and SOPs. Pluto can read them too.</EmptyDescription>
                </EmptyHeader>
                <EmptyContent><Button onClick={() => createDoc.mutate(null)}><FilePlusIcon /> Create a doc</Button></EmptyContent>
              </Empty>
            )
          ) : (
            <div className="space-y-0.5">
              {built!.folders.map((n) => renderNode(n, 0))}
              {built!.docs.map((d) => renderDoc(d, 0))}
            </div>
          )}
        </div>
      </DndContext>

      <div className="border-t p-2">
        <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={() => setShowArchived((v) => !v)} aria-pressed={showArchived}>
          <ArchiveIcon /> {showArchived ? "Hide archived" : "Show archived"}
        </Button>
      </div>

      <Dialog open={!!nameDialog} onOpenChange={(o) => !o && setNameDialog(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>{nameDialog?.mode === "rename" ? "Rename folder" : "New folder"}</DialogTitle></DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); saveName.mutate(); }} className="space-y-4">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Folder name" maxLength={255} aria-label="Folder name" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setNameDialog(null)}>Cancel</Button>
              <Button type="submit" disabled={!name.trim() || saveName.isPending}>{nameDialog?.mode === "rename" ? "Rename" : "Create"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTarget?.kind === "folder" ? "Delete this folder?" : "Delete this doc?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === "folder"
                ? `"${deleteTarget.label}" is removed. The docs and folders inside it move up one level.`
                : `"${deleteTarget?.label}" is removed for everyone in this workspace.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => deleteTarget && remove.mutate(deleteTarget)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}
