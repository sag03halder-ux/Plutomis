"use client";

/**
 * Lists (the lead sheets). One table of the places your people come from: where each came from, how many people it holds, how good they
 * look, which campaigns use it, and anything that needs a look. A whole row opens the list; the actions are always visible. The
 * Import history tab shows every import with who ran it and what it added.
 */

import { AiCreatedBadge } from "@/components/copilot/AiCreatedBadge";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Compass, FileSpreadsheet, History, Inbox, Link2, Loader2, MoreHorizontal, Plus, Rss, Search, Send, Trash2, Users, CalendarClock, MessageSquare, ListFilter, Sparkles, Landmark } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { InlineNotice } from "@/components/campaigns/targeting";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, PageContainer, PageHeader, StatusBadge } from "@/components/ds";
import CreateLeadSheetModal from "@/components/leads/CreateLeadSheetModal";
import { GuideLink } from "@/components/guides";
import { ImportHistory } from "@/components/lists/ImportHistory";
import { GRADE_LABEL, deleteWarning, filterLists, listSubline, mapList, needsAttention, qualitySegments, qualityText, SOURCE_LABELS, sourceLabel, type Grade, type UiList, type UsedFilter } from "@/components/lists/lists-model";
import { timeAgo } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { leadsApi, type ListSummary } from "@/lib/api/leads-api";
import { cn } from "@/lib/utils";

const SOURCE_ICON: Record<string, typeof Search> = {
  linkedin_search: Search, sales_navigator: Compass, linkedin_url_search: Link2, post_engagers: MessageSquare, feed_automation: Rss,
  custom_list: FileSpreadsheet, icp_daily: Sparkles, incoming_invitations: Inbox, sent_connection_requests: Send, existing_connections: Users, scheduled_post_campaigns: CalendarClock, vc_funds: Landmark,
};

const GRADE_BAR: Record<Grade, string> = { elite: "bg-primary", hot: "bg-primary/70", warm: "bg-primary/45", cold: "bg-muted-foreground/30", unscored: "bg-muted" };

const CAMPAIGN_DOT: Record<string, string> = { active: "bg-success", paused: "bg-warning", draft: "bg-neutral", completed: "bg-neutral" };

export function QualityBar({ grades, className }: { grades: ListSummary["grades"] | undefined; className?: string }) {
  const segs = qualitySegments(grades);
  if (segs.length === 0) return <span className="text-xs text-muted-foreground">No people</span>;
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div className="flex h-2 w-24 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Quality: ${qualityText(grades)}`} title={qualityText(grades)}>
        {segs.map((s) => <div key={s.grade} className={GRADE_BAR[s.grade]} style={{ width: `${s.pct}%` }} />)}
      </div>
      <span className="text-xs text-muted-foreground">{(() => {
        const top = segs.filter((s) => s.grade !== "unscored").sort((a, b) => b.count - a.count)[0];
        return top ? `Mostly ${GRADE_LABEL[top.grade].toLowerCase()}` : "Not scored";
      })()}</span>
    </div>
  );
}

export function UsedBy({ campaigns }: { campaigns: ListSummary["used_by"] | undefined }) {
  if (!campaigns || campaigns.length === 0) return <span className="text-sm text-muted-foreground">Not used</span>;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {campaigns.slice(0, 2).map((c) => (
        <Badge key={c.id} variant="outline" className="max-w-[10rem] gap-1.5 font-normal" title={`${c.name} (${c.status})`}>
          <span className={cn("size-1.5 shrink-0 rounded-full", CAMPAIGN_DOT[c.status] ?? "bg-muted-foreground/40")} aria-hidden />
          <span className="truncate">{c.name}</span>
          <span className="sr-only">{c.status}</span>
        </Badge>
      ))}
      {campaigns.length > 2 && <span className="text-xs text-muted-foreground">+{campaigns.length - 2}</span>}
    </span>
  );
}

function Health({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((h) => (
        <StatusBadge key={h} tone={h === "Import failed" ? "danger" : "warning"} dot={false}>
          <AlertCircle className="size-3" aria-hidden /> {h === "Empty" ? "Empty, finish setup" : h}
        </StatusBadge>
      ))}
    </span>
  );
}

/** A running import as a small chip with its percentage; the same on the table row and the phone card. */
function ImportingChip({ percent }: { percent: number }) {
  return (
    <StatusBadge tone="info" dot={false}>
      <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden /> Importing {percent}%
    </StatusBadge>
  );
}

export default function ListsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") === "imports" ? "imports" : "lists";

  const [search, setSearch] = useState("");
  const [source, setSource] = useState("all");
  const [used, setUsed] = useState<UsedFilter>("any");
  const [createOpen, setCreateOpen] = useState(sp.get("new") === "true");
  const [deleteTarget, setDeleteTarget] = useState<UiList | null>(null);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
  }, []);

  // ?new=true (the campaign creator sends people here to make a list) opens the create dialog, then leaves the URL clean
  useEffect(() => {
    if (sp.get("new") === "true") {
      setSp((cur) => {
        const n = new URLSearchParams(cur);
        n.delete("new");
        return n;
      }, { replace: true });
    }
    // run once for the initial URL
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sheets = useQuery({
    queryKey: ["lists", workspaceId, "sheets"],
    enabled: !!workspaceId,
    queryFn: async () => {
      const { data, error } = await leadsApi.listLeadSheets(workspaceId!);
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []).map((s) => mapList(s as any));
    },
    // an import in progress is polled every 2 seconds without swapping the table for a spinner; after an error, every 15
    refetchInterval: (q) => (q.state.data?.some((l) => l.importStatus === "in_progress") ? (q.state.status === "error" ? 15_000 : 2_000) : false),
    placeholderData: (prev) => prev,
  });
  const summaryQuery = useQuery({
    queryKey: ["lists", workspaceId, "summary"],
    enabled: !!workspaceId,
    queryFn: async () => {
      const { data, error } = await leadsApi.listsSummary();
      if (error || !data) throw new Error(error?.message ?? "Could not load list details");
      return data;
    },
  });
  const summary = useMemo(() => new Map((summaryQuery.data ?? []).map((s) => [s.id, s])), [summaryQuery.data]);

  const lists = useMemo(() => [...(sheets.data ?? [])].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""))), [sheets.data]);
  const visible = useMemo(() => filterLists(lists, summary, search, source, used), [lists, summary, search, source, used]);
  const people = lists.reduce((n, l) => n + l.people, 0);
  const filtersActive = search.trim() !== "" || source !== "all" || used !== "any";
  const clear = () => {
    setSearch("");
    setSource("all");
    setUsed("any");
  };

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["lists", workspaceId] });
  }, [qc, workspaceId]);

  const handleDelete = async () => {
    if (!deleteTarget || !workspaceId) return;
    setDeleting(true);
    // Same two steps as before: delete the list with its people; if that is refused (a campaign uses it), delete only the list.
    const { error: cascadeErr } = await leadsApi.deleteLeadSheetCascade(deleteTarget.id, workspaceId);
    if (!cascadeErr) {
      toast.success("List deleted");
    } else {
      const { error: plainErr } = await leadsApi.deleteLeadSheet(deleteTarget.id, workspaceId);
      if (plainErr) toast.error("Cannot delete", { description: plainErr.message });
      else toast.success("List deleted. Its people were kept.");
    }
    setDeleting(false);
    setDeleteTarget(null);
    setTyped("");
    refresh();
  };

  const warning = deleteTarget ? deleteWarning(deleteTarget, summary.get(deleteTarget.id)?.used_by ?? []) : null;
  const typedOk = !warning?.mustType || typed.trim() === deleteTarget?.name;
  const open = (l: UiList) => navigate(`/lists/${l.id}`);

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Lists"
        documentTitle="Lists"
        description={sheets.isLoading ? "Where your people come from" : `${lists.length.toLocaleString()} ${lists.length === 1 ? "list" : "lists"}, ${people.toLocaleString()} ${people === 1 ? "person" : "people"}. Pick a list to see its people or add more.`}
        actions={<><GuideLink slug="build-first-list" />{canWrite && <Button onClick={() => setCreateOpen(true)} data-tour="lists-new"><Plus /> New list</Button>}</>}
      />

      <Tabs value={tab} onValueChange={(v) => setSp((cur) => { const n = new URLSearchParams(cur); if (v === "imports") n.set("tab", "imports"); else n.delete("tab"); return n; }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="lists">Lists</TabsTrigger>
          <TabsTrigger value="imports"><History className="mr-1.5 size-3.5" /> Import history</TabsTrigger>
        </TabsList>

        <TabsContent value="lists" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[12rem] flex-1 basis-64 sm:max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search lists" aria-label="Search lists" className="h-9 pl-9 max-sm:h-11" />
            </div>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger className="h-9 w-[12.5rem] max-sm:h-11 max-sm:w-full" aria-label="Source"><SelectValue placeholder="Source" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sources</SelectItem>
                {Object.entries(SOURCE_LABELS).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={used} onValueChange={(v) => setUsed(v as UsedFilter)}>
              <SelectTrigger className="h-9 w-[10.5rem] max-sm:h-11 max-sm:w-full" aria-label="Used by campaigns"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Used or not</SelectItem>
                <SelectItem value="used">Used by a campaign</SelectItem>
                <SelectItem value="unused">Not used</SelectItem>
              </SelectContent>
            </Select>
            {filtersActive && <Button variant="ghost" size="sm" onClick={clear} className="max-sm:h-11">Clear</Button>}
          </div>

          {sheets.isError && !sheets.data ? (
            <InlineNotice tone="danger" title="Could not load your lists" action={<Button variant="outline" size="sm" onClick={() => sheets.refetch()} className="max-sm:h-11">Retry</Button>}>
              {(sheets.error as Error).message}
            </InlineNotice>
          ) : sheets.isLoading ? (
            <div className="rounded-xl border bg-card p-3" aria-busy="true">
              {[0, 1, 2, 3, 4].map((i) => <div key={i} className="flex items-center gap-3 border-b py-3 last:border-0"><Skeleton className="size-8 rounded-md" /><div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-1/3" /><Skeleton className="h-3 w-1/4" /></div></div>)}
            </div>
          ) : visible.length === 0 ? (
            filtersActive ? (
              <EmptyState
                variant="no-results"
                title="No lists match"
                description="Try a different search or clear the filters."
                action={{ label: "Clear filters", onClick: clear }}
                className="rounded-xl py-16"
              />
            ) : (
              <EmptyState
                icon={ListFilter}
                title="No lists yet"
                description="A list holds the people you find or import. Create one, then add people from LinkedIn, Sales Navigator or a CSV file."
                action={canWrite ? { label: "New list", onClick: () => setCreateOpen(true) } : undefined}
                className="rounded-xl py-16"
              />
            )
          ) : (
            <>
              {/* wide screens: the table */}
              <div data-tour="lists-table" className="hidden overflow-hidden rounded-xl border bg-card md:block">
                <table className="w-full caption-bottom text-sm">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Name</TableHead>
                      <TableHead className="text-right">People</TableHead>
                      <TableHead>Quality</TableHead>
                      <TableHead>Used by</TableHead>
                      <TableHead className="hidden lg:table-cell">Updated</TableHead>
                      <TableHead><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((l) => {
                      const s = summary.get(l.id);
                      const SrcIcon = SOURCE_ICON[l.source] ?? FileSpreadsheet;
                      const attention = needsAttention(l, s);
                      return (
                        <TableRow key={l.id} className="cursor-pointer" onClick={() => open(l)}>
                          <TableCell className="max-w-[22rem]">
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><SrcIcon className="size-4" aria-hidden /></span>
                              <span className="min-w-0">
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <Link to={`/lists/${l.id}`} onClick={(e) => e.stopPropagation()} className="block truncate font-medium hover:underline focus-visible:underline focus-visible:outline-none">{l.name}</Link>
                                  <AiCreatedBadge type="lead_sheet" id={l.id} compact />
                                </span>
                                <span className="block truncate text-xs text-muted-foreground">{listSubline(l, l.createdAt ? new Date(l.createdAt).toLocaleDateString() : "")}</span>
                                {(attention.length > 0 || l.importStatus === "in_progress") && (
                                  <span className="mt-1 flex flex-wrap items-center gap-1.5">
                                    {l.importStatus === "in_progress" && <ImportingChip percent={l.importProgress} />}
                                    <Health items={attention} />
                                  </span>
                                )}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{l.people.toLocaleString()}</TableCell>
                          <TableCell>{summaryQuery.isLoading ? <Skeleton className="h-3 w-24" /> : <QualityBar grades={s?.grades} />}</TableCell>
                          <TableCell className="max-w-[16rem]">{summaryQuery.isLoading ? <Skeleton className="h-3 w-20" /> : <UsedBy campaigns={s?.used_by} />}</TableCell>
                          <TableCell className="hidden whitespace-nowrap text-muted-foreground lg:table-cell" title={l.updatedAt ?? ""}>{timeAgo(l.updatedAt)}</TableCell>
                          <TableCell className="w-12" onClick={(e) => e.stopPropagation()}>
                            <RowMenu list={l} canWrite={canWrite} onOpen={() => open(l)} onAdd={() => navigate(`/lists/${l.id}?tab=add`)} onDelete={() => setDeleteTarget(l)} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </table>
              </div>

              {/* phones: one card per list */}
              <ul className="space-y-3 md:hidden">
                {visible.map((l) => {
                  const s = summary.get(l.id);
                  const SrcIcon = SOURCE_ICON[l.source] ?? FileSpreadsheet;
                  const attention = needsAttention(l, s);
                  return (
                    <li key={l.id} className="relative rounded-xl border bg-card p-4">
                      <div className="flex items-start gap-3">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><SrcIcon className="size-4" aria-hidden /></span>
                        <div className="min-w-0 flex-1">
                          <Link to={`/lists/${l.id}`} className="block truncate font-medium after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring">{l.name}</Link>
                          <AiCreatedBadge type="lead_sheet" id={l.id} compact className="mt-1" />
                          <p className="truncate text-xs text-muted-foreground">{sourceLabel(l.source)}</p>
                        </div>
                        <div className="relative z-10 -mr-2 -mt-1.5 shrink-0">
                          <RowMenu list={l} canWrite={canWrite} onOpen={() => open(l)} onAdd={() => navigate(`/lists/${l.id}?tab=add`)} onDelete={() => setDeleteTarget(l)} />
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                        <span className="tabular-nums"><strong className="font-medium">{l.people.toLocaleString()}</strong> <span className="text-muted-foreground">{l.people === 1 ? "person" : "people"}</span></span>
                        <QualityBar grades={s?.grades} />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <UsedBy campaigns={s?.used_by} />
                        {l.importStatus === "in_progress" && <ImportingChip percent={l.importProgress} />}
                        <Health items={attention} />
                      </div>
                    </li>
                  );
                })}
              </ul>
              {summaryQuery.isError && <p className="text-xs text-muted-foreground">Quality and campaign details could not be loaded. <button className="underline" onClick={() => summaryQuery.refetch()}>Retry</button></p>}
            </>
          )}
        </TabsContent>

        <TabsContent value="imports" className="mt-4">
          <ImportHistory />
        </TabsContent>
      </Tabs>

      <CreateLeadSheetModal open={createOpen} onOpenChange={(o) => { setCreateOpen(o); if (!o) refresh(); }} />

      <Dialog open={!!deleteTarget} onOpenChange={(o) => { if (!o && !deleting) { setDeleteTarget(null); setTyped(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{warning?.title}</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">{warning?.lines.map((line) => <p key={line}>{line}</p>)}</div>
            </DialogDescription>
          </DialogHeader>
          {warning?.mustType && (
            <div className="space-y-1.5">
              <Label htmlFor="confirm-list-name">Type the list name to confirm</Label>
              <Input id="confirm-list-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" placeholder={deleteTarget?.name} />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setDeleteTarget(null); setTyped(""); }} disabled={deleting}>Cancel</Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting || !typedOk}>
              {deleting ? <><Loader2 className="animate-spin" /> Deleting</> : <><Trash2 /> Delete list</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}

function RowMenu({ list, canWrite, onOpen, onAdd, onDelete }: { list: UiList; canWrite: boolean; onOpen: () => void; onAdd: () => void; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-9 max-sm:size-11" aria-label={`Actions for ${list.name}`}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onOpen}><Users /> View people</DropdownMenuItem>
        {canWrite && <DropdownMenuItem onSelect={onAdd}><Plus /> Add people</DropdownMenuItem>}
        {canWrite && <DropdownMenuSeparator />}
        {canWrite && <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onDelete}><Trash2 /> Delete</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
