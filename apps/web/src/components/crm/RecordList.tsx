"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type VisibilityState } from "@tanstack/react-table";
import { AlertCircle, ArrowDown, ArrowUp, Building2, Columns3, Download, Loader2, Tag as TagIcon, Unlink, UserRoundCheck, Users } from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BulkBar } from "@/components/ds/BulkBar";
import { DensityToggle } from "@/components/ds/DensityToggle";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { FilterBar, hasActiveFilters } from "@/components/crm/FilterBar";
import { SavedViewsMenu } from "@/components/crm/SavedViewsMenu";
import { SavedViewsRail } from "@/components/crm/SavedViewsRail";
import { ScrollHint } from "@/components/crm/ScrollHint";
import { OutreachBar } from "@/components/crm/OutreachBar";
import { NotesIndicator } from "@/components/meeting-notes/NotesIndicator";
import { OutreachScopeList, OutreachScopeMenu, ScopeChip, scopeKindLabel, scopeItems } from "@/components/crm/OutreachScopeList";
import { LeadModal } from "@/components/crm/LeadModal";
import { PersonPanel } from "@/components/crm/PersonPanel";
import { peopleToCsv } from "@/components/crm/people-export";
import { funnelToFilter, hasScope, normalizeScope, paramsFromScope, scopeFromParams, withoutScope, type OutreachParams } from "@/components/crm/outreach-state";
import StatusPill from "@/components/leads/StatusPill";
import { relativeDays } from "@/lib/lead-status";
import { TagChip } from "@/components/crm/TagChip";
import { TagPicker } from "@/components/crm/TagPicker";
import { initials, propertyValueText, timeAgo } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type CompanyRow, type ListFilters, type ListPage, type ListSort, type PersonRow, type PropertyDefinition, type SavedView } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { useListOptions, usePropertyDefinitions, useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useDensity } from "@/lib/density";
import { useIsMobile } from "@/hooks/use-mobile";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { cn } from "@/lib/utils";

type Kind = "person" | "company";
type Row = PersonRow | CompanyRow;

const DEFAULT_COLUMNS: Record<Kind, string[]> = {
  person: ["name", "company", "owner", "tags", "last_interaction"],
  company: ["name", "domain", "people", "deals", "owner", "tags"],
};
/** Columns of the Outreach view: what the old Lead Tracker showed per lead, now per person. */
const OUTREACH_COLUMNS = ["name", "company", "outreach_status", "campaigns", "outreach_activity", "meeting_notes"];
/** The default before the meeting notes column existed: a stored list that equals it gets the new column too. */
const OUTREACH_COLUMNS_BEFORE_NOTES = ["name", "company", "outreach_status", "campaigns", "outreach_activity"];
/**
 * Widths of the table cells. The name column takes whatever the others leave and truncates; the rest keep to their content up
 * to a cap, so the default columns fit in a 1280px window and more columns scroll inside the table.
 */
const NAME_CELL = "w-full min-w-[12rem] max-w-0";
const CELL_WIDTH: Record<string, string> = {
  name: NAME_CELL,
  company: "max-w-[10rem]",
  domain: "max-w-[11rem]",
  industry: "max-w-[10rem]",
  email: "max-w-[13rem]",
  location: "max-w-[10rem]",
  owner: "max-w-[9rem]",
  tags: "max-w-[12rem]",
  campaigns: "max-w-[10rem]",
  select: "w-10",
};
const DEFAULT_SORT: Record<Kind, ListSort> = {
  person: { field: "last_interaction", dir: "desc" },
  company: { field: "name", dir: "asc" },
};
/** Columns the server can sort by. */
const SORTABLE: Record<Kind, Set<string>> = {
  person: new Set(["name", "company", "last_interaction", "created"]),
  company: new Set(["name", "created"]),
};
const SORT_FIELD: Record<string, string> = { last_interaction: "last_interaction", created: "created", name: "name", company: "company" };

const storageKey = (kind: Kind, outreach: boolean) => `crm.columns.${kind}${outreach ? ".outreach" : ""}`;
const readColumns = (kind: Kind, outreach: boolean): string[] => {
  const fallback = outreach ? OUTREACH_COLUMNS : DEFAULT_COLUMNS[kind];
  try {
    const raw = localStorage.getItem(storageKey(kind, outreach));
    const parsed = raw ? JSON.parse(raw) : null;
    if (outreach && JSON.stringify(parsed) === JSON.stringify(OUTREACH_COLUMNS_BEFORE_NOTES)) return fallback;
    return Array.isArray(parsed) && parsed.every((x) => typeof x === "string") ? parsed : fallback;
  } catch {
    return fallback;
  }
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Like `same`, but the order of the object keys does not matter (the Outreach view's saved filters mix two sources). */
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const sameFilters = (a: ListFilters, b: ListFilters) => stable(a) === stable(b);
/** The campaign status is the one saved filter All people has no control for, so a view that carries it opens in the Outreach view. */
const hasOutreachOnlyFilters = (f: ListFilters | null | undefined) => !!(f && f.campaign_state);

/** The lead sheet or campaign selection of the All people view (the Outreach view keeps its own in `OutreachMode`). */
export interface ScopeMode {
  params: Pick<OutreachParams, "campaign" | "sheet" | "by">;
  onChange: (next: Partial<OutreachParams>) => void;
}

export interface OutreachMode {
  params: OutreachParams;
  onChange: (next: Partial<OutreachParams>) => void;
  /** A row id (a person id, or `lead:<id>`) to open in the lead modal as soon as the list has it; `onOpened` clears it from the URL. */
  openId?: string | null;
  onOpened?: () => void;
}

interface RecordListProps {
  kind: Kind;
  outreach?: OutreachMode;
  /** All people only: the Lead sheets | Campaigns filter (state in the URL, see outreach-state.ts). */
  scope?: ScopeMode;
  /** All people only: a saved view that carries a campaign status (which All people cannot show) belongs to the Outreach view; open it there. */
  onOpenInOutreach?: (view: SavedView) => void;
  /** Outreach only: a saved view picked in All people, applied on mount. */
  initialView?: SavedView | null;
}

export function RecordList({ kind, outreach, scope, onOpenInOutreach, initialView }: RecordListProps) {
  const isOutreach = !!outreach && kind === "person";
  // the saved views rail stays in view beside a long table
  useStickyRails();
  // The lead sheet / campaign filter: the Outreach view's own state, or the one the All people view is given (people only)
  const scopeMode: ScopeMode | null = kind !== "person" ? null : isOutreach ? { params: outreach!.params, onChange: outreach!.onChange } : scope ?? null;
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: members = [] } = useWorkspaceMembers();
  const { data: defs = [] } = usePropertyDefinitions(kind);
  const { canWrite } = useWorkspaceRole();

  const [filters, setFilters] = useState<ListFilters>(() =>
    isOutreach && initialView ? withoutScope(initialView.filters ?? {}) : isOutreach && outreach!.params.q ? { q: outreach!.params.q } : {},
  );
  const [sort, setSort] = useState<ListSort>(DEFAULT_SORT[kind]);
  const [columns, setColumns] = useState<string[]>(() => (isOutreach && initialView?.columns?.length ? initialView.columns : readColumns(kind, isOutreach)));
  // The row open in the lead modal: its id, plus the last row seen so the modal survives the table refreshing (or the row leaving the filter).
  const [openId, setOpenId] = useState<string | null>(null);
  const openSnapshot = useRef<PersonRow | null>(null);
  const [activeView, setActiveView] = useState<SavedView | null>(() => (isOutreach ? initialView ?? null : null));
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  // compact density (the switch above the table) tightens the rows; comfortable is how the table has always looked
  const [density] = useDensity();
  const compact = density === "compact";
  // On a phone People become cards: a table of six columns cannot be read at 390px
  const isMobile = useIsMobile();
  // All people: the person panel (a quick look beside the table). The Outreach view keeps its lead modal instead.
  const [panelId, setPanelId] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey(kind, isOutreach), JSON.stringify(columns));
    } catch {
      /* private mode: the choice just is not remembered */
    }
  }, [kind, isOutreach, columns]);

  // Debounce the search box so every keystroke is not a request.
  const [debouncedQ, setDebouncedQ] = useState(filters.q);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(filters.q), 250);
    return () => clearTimeout(t);
  }, [filters.q]);
  // The search and the other People filters; the status and campaign of the Outreach view are added on top.
  const requestFilters = useMemo<ListFilters>(() => ({ ...filters, q: debouncedQ }), [filters, debouncedQ]);

  const outStatuses = outreach?.params.statuses;
  const outCampaign = outreach?.params.campaign;
  const outSheet = outreach?.params.sheet;
  const outSort = outreach?.params.sort;
  const allCampaign = !isOutreach ? scopeMode?.params.campaign ?? null : null;
  const allSheet = !isOutreach ? scopeMode?.params.sheet ?? null : null;
  const outNotes = !!outreach?.params.notes;
  // a funnel bar the list was opened from; keyed by its text so the request does not change identity on every render
  const outFunnelKey = outreach?.params.funnel ? JSON.stringify(outreach.params.funnel) : "";
  const request = useMemo(
    () =>
      isOutreach
        ? {
            filters: {
              ...requestFilters,
              ...(outStatuses && outStatuses.length ? { outreach_status: outStatuses } : {}),
              ...(outNotes ? { has_notes: true } : {}),
              ...scopeFromParams({ campaign: outCampaign ?? null, sheet: outSheet ?? null }),
              ...funnelToFilter(outFunnelKey ? JSON.parse(outFunnelKey) : undefined),
            },
            sort: { field: outSort ?? "recent" },
            mode: "outreach" as const,
          }
        : { filters: { ...requestFilters, ...scopeFromParams({ campaign: allCampaign, sheet: allSheet }) }, sort },
    [isOutreach, requestFilters, sort, outStatuses, outCampaign, outSheet, outSort, outFunnelKey, outNotes, allCampaign, allSheet],
  );
  const query = useInfiniteQuery<ListPage<Row>>({
    queryKey: kind === "person" ? queryKeys.crm.people(workspaceId, request) : queryKeys.crm.companies(workspaceId, request),
    queryFn: ({ pageParam, signal }) =>
      (kind === "person" ? crmApi.listPeople : crmApi.listCompanies)({ ...request, cursor: (pageParam as string | null) ?? null, limit: 50 }, signal) as Promise<ListPage<Row>>,
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled: !!workspaceId,
    placeholderData: (prev) => prev,
  });
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const total = query.data?.pages[0]?.total ?? null;

  // A change of filters or sort drops the selection: it could point at rows no longer shown.
  useEffect(() => setSelected({}), [request]);

  const memberName = (id: string) => members.find((m) => m.user_id === id)?.name ?? "Member";

  const columnDefs = useMemo<ColumnDef<Row>[]>(() => {
    const owner: ColumnDef<Row> = {
      id: "owner",
      header: "Owner",
      cell: ({ row }) => {
        const m = members.find((x) => x.user_id === row.original.owner_user_id);
        return m ? (
          <span className="flex items-center gap-2 text-sm"><MemberAvatar member={m} className="size-5" /><span className="truncate">{m.name}</span></span>
        ) : (
          <span className="text-sm text-muted-foreground">Unassigned</span>
        );
      },
    };
    const tags: ColumnDef<Row> = {
      id: "tags",
      header: "Tags",
      cell: ({ row }) => (
        <span className="flex flex-wrap gap-1">
          {row.original.tags.slice(0, 3).map((t) => <TagChip key={t.id} tag={t} />)}
          {row.original.tags.length > 3 && <span className="text-xs text-muted-foreground">+{row.original.tags.length - 3}</span>}
        </span>
      ),
    };
    const base: ColumnDef<Row>[] =
      kind === "person"
        ? [
            {
              id: "name",
              header: "Name",
              cell: ({ row }) => {
                const p = row.original as PersonRow;
                if (p.unlinked) {
                  return (
                    <span className="flex min-w-0 items-center gap-3">
                      <Avatar className={compact ? "size-6" : "size-8"}>
                        {p.avatar_url && <AvatarImage src={p.avatar_url} alt="" loading="lazy" />}
                        <AvatarFallback className="text-xs">{initials(p.full_name)}</AvatarFallback>
                      </Avatar>
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="block truncate text-sm font-medium">{p.full_name || "Unknown"}</span>
                          <Badge variant="outline" className="shrink-0 gap-1 text-[11px] font-normal text-muted-foreground" title="This lead has no LinkedIn id or email to build a profile from">
                            <Unlink className="size-3" /> No profile
                          </Badge>
                        </span>
                        {!compact && <span className="block truncate text-xs text-muted-foreground">{[p.headline, p.company_name].filter(Boolean).join(" · ")}</span>}
                      </span>
                    </span>
                  );
                }
                const cell = (
                  <>
                    <Avatar className={compact ? "size-6" : "size-8"}>
                      {p.avatar_url && <AvatarImage src={p.avatar_url} alt="" loading="lazy" />}
                      <AvatarFallback className="text-xs">{initials(p.full_name)}</AvatarFallback>
                    </Avatar>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{p.full_name || "Unnamed"}</span>
                      {!compact && <span className="block truncate text-xs text-muted-foreground">{p.headline ?? p.primary_email ?? ""}</span>}
                    </span>
                  </>
                );
                // In the Outreach view the whole row opens the lead modal, so the name is not a link of its own.
                return isOutreach ? (
                  <span className="flex min-w-0 items-center gap-3">{cell}</span>
                ) : (
                  <Link to={`/crm/people/${p.id}`} onClick={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-3 focus-visible:outline-none">{cell}</Link>
                );
              },
            },
            { id: "company", header: "Company", cell: ({ row }) => <span className="block truncate text-sm">{(row.original as PersonRow).company?.name ?? (row.original as PersonRow).company_name ?? ""}</span> },
            ...(isOutreach
              ? ([
                  {
                    id: "outreach_status",
                    header: "Outreach status",
                    cell: ({ row }) => {
                      const o = (row.original as PersonRow).outreach;
                      return o ? <StatusPill status={o.status} /> : null;
                    },
                  },
                  {
                    id: "campaigns",
                    header: "Campaigns",
                    cell: ({ row }) => {
                      const c = (row.original as PersonRow).outreach?.campaigns ?? [];
                      if (c.length === 0) return <span className="text-sm text-muted-foreground">None</span>;
                      const label = c[0]!.name ?? c[0]!.sheet_name ?? "No campaign";
                      return (
                        <span className="flex min-w-0 items-center gap-1.5 text-sm">
                          <span className="truncate">{label}</span>
                          {c.length > 1 && <span className="shrink-0 text-xs text-muted-foreground">+{c.length - 1} more</span>}
                        </span>
                      );
                    },
                  },
                  {
                    id: "meeting_notes",
                    header: "Notes",
                    cell: ({ row }) => <NotesIndicator note={(row.original as PersonRow).meeting_notes ?? null} />,
                  },
                  { id: "messages", header: "Messages sent", cell: ({ row }) => <span className="text-sm tabular-nums">{(row.original as PersonRow).outreach?.messages_sent ?? 0}</span> },
                  {
                    id: "outreach_activity",
                    header: "Last activity",
                    cell: ({ row }) => {
                      const o = (row.original as PersonRow).outreach;
                      return o ? <span className="block whitespace-nowrap text-xs text-muted-foreground"><span className="block">{o.last_activity_label}</span><span>{relativeDays(o.last_activity_at)}</span></span> : null;
                    },
                  },
                ] as ColumnDef<Row>[])
              : []),
            { id: "email", header: "Email", cell: ({ row }) => <span className="block truncate text-sm">{(row.original as PersonRow).primary_email ?? ""}</span> },
            { id: "location", header: "Location", cell: ({ row }) => <span className="block truncate text-sm">{(row.original as PersonRow).location ?? ""}</span> },
            owner,
            tags,
            { id: "leads", header: "In campaigns", cell: ({ row }) => <span className="text-sm tabular-nums">{(row.original as PersonRow).lead_count}</span> },
            { id: "last_interaction", header: "Last activity", cell: ({ row }) => <span className="whitespace-nowrap text-sm text-muted-foreground">{timeAgo((row.original as PersonRow).last_interaction_at)}</span> },
            { id: "created", header: "Added", cell: ({ row }) => <span className="whitespace-nowrap text-sm text-muted-foreground">{timeAgo(row.original.created_at)}</span> },
          ]
        : [
            {
              id: "name",
              header: "Name",
              cell: ({ row }) => {
                const c = row.original as CompanyRow;
                return (
                  <Link to={`/crm/companies/${c.id}`} onClick={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-3 focus-visible:outline-none">
                    <Avatar className="size-8 rounded-md">
                      {c.logo_url && <AvatarImage src={c.logo_url} alt="" loading="lazy" />}
                      <AvatarFallback className="rounded-md text-xs">{initials(c.name)}</AvatarFallback>
                    </Avatar>
                    <span className="block truncate text-sm font-medium">{c.name || "Unnamed"}</span>
                  </Link>
                );
              },
            },
            { id: "domain", header: "Domain", cell: ({ row }) => <span className="block truncate text-sm">{(row.original as CompanyRow).domain ?? ""}</span> },
            { id: "industry", header: "Industry", cell: ({ row }) => <span className="block truncate text-sm">{(row.original as CompanyRow).industry ?? ""}</span> },
            { id: "people", header: "People", cell: ({ row }) => <span className="text-sm tabular-nums">{(row.original as CompanyRow).people_count}</span> },
            { id: "deals", header: "Open deals", cell: ({ row }) => <span className="text-sm tabular-nums">{(row.original as CompanyRow).open_deals}</span> },
            owner,
            tags,
            { id: "created", header: "Added", cell: ({ row }) => <span className="whitespace-nowrap text-sm text-muted-foreground">{timeAgo(row.original.created_at)}</span> },
          ];
    const props: ColumnDef<Row>[] = defs.map((d: PropertyDefinition) => ({
      id: `prop:${d.id}`,
      header: d.label,
      cell: ({ row }) => <span className="block truncate text-sm">{propertyValueText(d, row.original.properties[d.id], memberName).replace(/^Empty$/, "")}</span>,
    }));
    const select: ColumnDef<Row> = {
      id: "select",
      header: ({ table }) => (
        <Checkbox
          checked={table.getIsAllRowsSelected() ? true : table.getIsSomeRowsSelected() ? "indeterminate" : false}
          onCheckedChange={(v) => table.toggleAllRowsSelected(v === true)}
          aria-label="Select all rows on this page"
        />
      ),
      cell: ({ row }) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={row.getIsSelected()} disabled={!row.getCanSelect()} onCheckedChange={(v) => row.toggleSelected(v === true)} aria-label={`Select ${"full_name" in row.original ? row.original.full_name : (row.original as CompanyRow).name}`} />
        </span>
      ),
    };
    return kind === "person" && canWrite ? [select, ...base, ...props] : [...base, ...props];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, isOutreach, members, defs, canWrite, compact]);

  const visibility = useMemo<VisibilityState>(() => {
    const v: VisibilityState = { select: true };
    for (const c of columnDefs) if (c.id && c.id !== "select") v[c.id] = columns.includes(c.id) || c.id === "name";
    return v;
  }, [columnDefs, columns]);

  const table = useReactTable({
    data: rows,
    columns: columnDefs,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (r) => r.id,
    state: { columnVisibility: visibility, rowSelection: selected },
    onRowSelectionChange: (u) => setSelected((prev) => (typeof u === "function" ? u(prev) : u)),
    enableRowSelection: (r) => kind === "person" && !(r.original as PersonRow).unlinked,
    manualSorting: true,
  });

  const selectedIds = Object.keys(selected).filter((id) => selected[id]);
  const bulk = useMutation({
    mutationFn: (v: { add?: string[]; remove?: string[] }) => crmApi.bulkTag({ person_ids: selectedIds, add_tag_ids: v.add, remove_tag_ids: v.remove }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: queryKeys.crm.all(workspaceId) });
      toast.success(`Updated ${r.updated} ${r.updated === 1 ? "person" : "people"}`);
    },
    onError: (e: Error) => toast.error("Could not update the tags", { description: e.message }),
  });

  const bulkOwner = useMutation({
    mutationFn: (ownerId: string | null) => crmApi.bulkOwner({ person_ids: selectedIds, owner_user_id: ownerId }),
    onSuccess: (r, ownerId) => {
      qc.invalidateQueries({ queryKey: queryKeys.crm.all(workspaceId) });
      toast.success(ownerId ? `Assigned ${r.updated} ${r.updated === 1 ? "person" : "people"}` : `Unassigned ${r.updated} ${r.updated === 1 ? "person" : "people"}`);
    },
    onError: (e: Error) => toast.error("Could not change the owner", { description: e.message }),
  });
  /** Downloads the people picked, from the rows already on screen. */
  const exportSelected = () => {
    const picked = rows.filter((r) => selected[r.id]) as PersonRow[];
    const csv = peopleToCsv(picked, (id) => (id ? memberName(id) : ""));
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `people-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${picked.length} ${picked.length === 1 ? "person" : "people"}`);
  };

  const toggleSort = (field: string) => {
    const f = SORT_FIELD[field] ?? field;
    setSort((s) => (s.field === f ? { field: f, dir: s.dir === "asc" ? "desc" : "asc" } : { field: f, dir: f === "name" || f === "company" ? "asc" : "desc" }));
  };

  /** What a saved view stores in the Outreach view: the filter bar's filters plus the selected lead sheet or campaign. */
  const savedFilters: ListFilters = scopeMode ? { ...filters, ...scopeFromParams(scopeMode.params) } : filters;
  const selectView = (v: SavedView | null) => {
    if (!isOutreach && v && hasOutreachOnlyFilters(v.filters)) {
      onOpenInOutreach?.(v);
      return;
    }
    setActiveView(v);
    setFilters(scopeMode ? withoutScope(v?.filters ?? {}) : v?.filters ?? {});
    // the view's lead sheet or campaign becomes the selection (absent ones clear it), in All people as in Outreach
    if (scopeMode) scopeMode.onChange(paramsFromScope(v?.filters ?? {}));
    setSort(v?.sort ?? DEFAULT_SORT[kind]);
    setColumns(v?.columns && v.columns.length ? v.columns : isOutreach ? OUTREACH_COLUMNS : DEFAULT_COLUMNS[kind]);
  };
  const dirty = activeView
    ? !(scopeMode ? sameFilters(savedFilters, normalizeScope(activeView.filters ?? {})) : same(filters, activeView.filters ?? {})) || !same(sort, activeView.sort ?? DEFAULT_SORT[kind]) || !same(columns, activeView.columns ?? (isOutreach ? OUTREACH_COLUMNS : DEFAULT_COLUMNS[kind]))
    : false;

  const pickable = columnDefs.filter((c) => c.id && c.id !== "select" && c.id !== "name");
  const scopeActive = !!scopeMode && hasScope(scopeMode.params);
  const outreachFiltersActive = isOutreach && ((outStatuses?.length ?? 0) > 0 || scopeActive || !!outFunnelKey || outNotes);
  const filtersActive = hasActiveFilters(filters) || outreachFiltersActive || (!isOutreach && scopeActive);
  const clearAll = () => {
    setFilters({});
    if (isOutreach) outreach!.onChange({ statuses: [], campaign: null, sheet: null, funnel: undefined, notes: false });
    else if (scopeMode) scopeMode.onChange({ campaign: null, sheet: null });
  };
  // the name of the selection, for the chip, the footer and the empty state (the options are cached; the rail reads the same query)
  const listOptions = useListOptions();
  const scopeBy = scopeMode?.params.by ?? "sheets";
  const scopeId = scopeMode ? (scopeBy === "campaigns" ? scopeMode.params.campaign : scopeMode.params.sheet) : null;
  const scopeName = scopeId ? scopeItems(listOptions.data, scopeBy).find((i) => i.id === scopeId)?.name ?? null : null;
  const noun = kind === "person" ? "people" : "companies";
  const colSpan = table.getVisibleLeafColumns().length;

  const scopeValue = scopeMode ? { campaign: scopeMode.params.campaign, sheet: scopeMode.params.sheet, by: scopeMode.params.by } : null;
  const changeScope = (patch: Partial<NonNullable<typeof scopeValue>>) => {
    // picking a name or switching the option leaves the saved view's filters in place, so the view shows as changed
    scopeMode!.onChange(patch);
  };
  // the open row: the live one when the table still has it, else the last one seen
  const liveOpen = openId ? rows.find((r) => r.id === openId) ?? null : null;
  if (liveOpen) openSnapshot.current = liveOpen as PersonRow;
  const openRow = openId ? ((liveOpen as PersonRow | null) ?? openSnapshot.current) : null;
  const openRowModal = (r: PersonRow) => {
    openSnapshot.current = r;
    setOpenId(r.id);
  };
  // a link from the calendar names the row to open; when the list has it, open it once and drop the parameter
  const linkedOpenId = isOutreach ? outreach!.openId ?? null : null;
  useEffect(() => {
    if (!linkedOpenId) return;
    const hit = rows.find((r) => r.id === linkedOpenId);
    if (hit) {
      openRowModal(hit as PersonRow);
      outreach!.onOpened?.();
    }
    // openRowModal only sets state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedOpenId, rows]);

  return (
    // Rail and table side by side from ~1180px; below that the rail is a dropdown above the table
    <div className="grid min-w-0 gap-6 min-[1180px]:grid-cols-[13rem_minmax(0,1fr)]">
      <div className="hidden min-[1180px]:block">
        <div className="sticky top-4 max-h-[calc(100svh-2rem)] overflow-y-auto pr-1">
          <SavedViewsRail kind={kind} activeViewId={activeView?.id ?? null} onSelect={selectView} current={{ filters: savedFilters, columns, sort }} dirty={dirty} hasSelection={scopeActive}>
            {scopeValue && <OutreachScopeList value={scopeValue} onChange={changeScope} className="pt-2" heading="Filter by" />}
          </SavedViewsRail>
        </div>
      </div>

      <div className="min-w-0 space-y-4">
        {isOutreach && <OutreachBar params={outreach!.params} onChange={outreach!.onChange} filters={requestFilters} people={total} />}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-72">
            <FilterBar kind={kind} filters={filters} onChange={setFilters} />
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-2 min-[1180px]:hidden">
              {scopeValue && <OutreachScopeMenu value={scopeValue} onChange={changeScope} />}
              <SavedViewsMenu kind={kind} activeViewId={activeView?.id ?? null} onSelect={selectView} current={{ filters: savedFilters, columns, sort }} dirty={dirty} />
            </div>
            <DensityToggle />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-9">
                  <Columns3 /> Columns
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
                <DropdownMenuLabel>Show columns</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {pickable.map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c.id}
                    checked={columns.includes(c.id!)}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(on) => setColumns((cur) => (on ? [...cur, c.id!] : cur.filter((x) => x !== c.id)))}
                  >
                    {typeof c.header === "string" ? c.header : c.id}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {!isOutreach && scopeActive && scopeValue && (
          <div className="flex flex-wrap items-center gap-2" data-testid="scope-chip-row">
            <ScopeChip by={scopeBy} name={scopeName} onClear={() => changeScope({ campaign: null, sheet: null })} />
          </div>
        )}

        <BulkBar count={selectedIds.length} noun="selected" onClear={() => setSelected({})}>
          <TagPicker value={[]} onChange={(ids) => ids.length && bulk.mutate({ add: ids })}>
            <Button variant="ghost" size="sm" disabled={bulk.isPending}><TagIcon /> Add tag</Button>
          </TagPicker>
          <TagPicker value={[]} onChange={(ids) => ids.length && bulk.mutate({ remove: ids })} allowCreate={false}>
            <Button variant="ghost" size="sm" disabled={bulk.isPending}>Remove tag</Button>
          </TagPicker>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" disabled={bulkOwner.isPending}><UserRoundCheck /> Assign owner</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 w-56 overflow-y-auto">
              <DropdownMenuLabel>Owner of {selectedIds.length} {selectedIds.length === 1 ? "person" : "people"}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {members.map((m) => (
                <DropdownMenuItem key={m.user_id} onSelect={() => bulkOwner.mutate(m.user_id)}>
                  <MemberAvatar member={m} className="size-5" /> <span className="truncate">{m.name}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => bulkOwner.mutate(null)}>Unassign</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="ghost" size="sm" onClick={exportSelected}><Download /> Export CSV</Button>
        </BulkBar>

        {query.isError && !query.data ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> {(query.error as Error)?.message || `Could not load ${noun}.`}</span>
            <span className="flex shrink-0 gap-2">
              {(isOutreach ? filtersActive : scopeActive) && <Button variant="outline" size="sm" onClick={clearAll}>Clear filters</Button>}
              <Button variant="outline" size="sm" onClick={() => query.refetch()}>Retry</Button>
            </span>
          </div>
        ) : query.isLoading ? (
          <div className="rounded-xl border bg-card p-3" aria-busy="true">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 border-b py-3 last:border-0">
                <Skeleton className="size-8 rounded-full" />
                <div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-1/3" /><Skeleton className="h-3 w-1/2" /></div>
              </div>
            ))}
          </div>
        ) : rows.length === 0 ? (
          <Empty className="rounded-xl border border-dashed py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">{kind === "person" ? <Users /> : <Building2 />}</EmptyMedia>
              <EmptyTitle>{filtersActive ? `No ${noun} match` : `No ${noun} yet`}</EmptyTitle>
              <EmptyDescription>
                {!isOutreach && scopeActive && !hasActiveFilters(filters)
                  ? `Nobody in this ${scopeKindLabel(scopeBy)} is in People yet. Leads without a LinkedIn profile or email only show in the Outreach view.`
                  : filtersActive
                  ? "Try removing a filter or searching for something else."
                  : isOutreach
                    ? "People show up here once their leads are in a campaign. Import leads into a list on the Lists page and add them to a campaign."
                  : kind === "person"
                    ? "People appear here once your leads are linked to them. An admin can do this from Settings, CRM, Data."
                    : "Companies appear here once your leads are linked to people. An admin can do this from Settings, CRM, Data."}
              </EmptyDescription>
            </EmptyHeader>
            {filtersActive && <Button variant="outline" onClick={clearAll}>Clear filters</Button>}
          </Empty>
        ) : isMobile && kind === "person" ? (
          <ul className={cn("space-y-2 transition-opacity", query.isFetching && !query.isFetchingNextPage && "opacity-70")} aria-label="People">
            {(rows as PersonRow[]).map((p) => {
              const o = p.outreach;
              const open = () => {
                if (isOutreach) return openRowModal(p);
                if (!p.unlinked) return setPanelId(p.id);
                navigate(`/crm/people/${p.id}`);
              };
              return (
                <li key={p.id} className={cn("flex items-start gap-3 rounded-xl border bg-card p-3", selected[p.id] && "border-primary/50 bg-primary/5")}>
                  {canWrite && !p.unlinked && (
                    <Checkbox className="mt-2.5" checked={!!selected[p.id]} onCheckedChange={(v) => setSelected((cur) => ({ ...cur, [p.id]: v === true }))} aria-label={`Select ${p.full_name}`} />
                  )}
                  <button type="button" onClick={open} className="flex min-w-0 flex-1 items-start gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Avatar className="size-10">
                      {p.avatar_url && <AvatarImage src={p.avatar_url} alt="" loading="lazy" />}
                      <AvatarFallback className="text-xs">{initials(p.full_name)}</AvatarFallback>
                    </Avatar>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{p.full_name || "Unnamed"}</span>
                        {p.unlinked && <Badge variant="outline" className="shrink-0 gap-1 text-xs font-normal text-muted-foreground"><Unlink className="size-3" /> No profile</Badge>}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">{p.headline || p.company?.name || p.company_name || p.primary_email || ""}</span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                        {isOutreach && o ? <StatusPill status={o.status} /> : p.tags.slice(0, 2).map((t) => <TagChip key={t.id} tag={t} />)}
                        <span className="text-xs text-muted-foreground">{isOutreach && o ? `${o.last_activity_label}, ${relativeDays(o.last_activity_at)}` : timeAgo(p.last_interaction_at)}</span>
                      </span>
                    </span>
                  </button>
                  {isOutreach && p.meeting_notes && <span className="mt-2.5 shrink-0"><NotesIndicator note={p.meeting_notes} /></span>}
                </li>
              );
            })}
            {query.hasNextPage && (
              <li className="text-center">
                <Button variant="ghost" size="sm" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
                  {query.isFetchingNextPage ? <><Loader2 className="animate-spin" /> Loading more</> : "Load more"}
                </Button>
              </li>
            )}
          </ul>
        ) : (
          <ScrollHint className={cn("rounded-xl border bg-card transition-opacity", query.isFetching && !query.isFetchingNextPage && "opacity-70")} scrollClassName="rounded-xl">
            <table className="w-full caption-bottom text-sm">
              <TableHeader>
                {table.getHeaderGroups().map((hg) => (
                  <TableRow key={hg.id} className="hover:bg-transparent">
                    {hg.headers.map((h) => {
                      const sortable = !isOutreach && SORTABLE[kind].has(h.column.id);
                      const field = SORT_FIELD[h.column.id] ?? h.column.id;
                      const on = sort.field === field;
                      return (
                        <TableHead key={h.id} className={cn("whitespace-nowrap", compact && "h-8", h.column.id === "select" ? "w-10" : h.column.id === "name" && "min-w-[12rem]")} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                          {h.isPlaceholder ? null : sortable ? (
                            <button type="button" onClick={() => toggleSort(h.column.id)} className="inline-flex items-center gap-1 hover:text-foreground">
                              {flexRender(h.column.columnDef.header, h.getContext())}
                              {on && (sort.dir === "asc" ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />)}
                            </button>
                          ) : (
                            flexRender(h.column.columnDef.header, h.getContext())
                          )}
                        </TableHead>
                      );
                    })}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => {
                  const person = kind === "person" ? (row.original as PersonRow) : null;
                  const open = () => {
                    // the Outreach view opens the lead modal, a lead without a profile included; the other lists open the record page
                    if (isOutreach && person) return openRowModal(person);
                    // All people: a quick look in the person panel; the name link and "Open record" go to the page
                    if (person && !person.unlinked) return setPanelId(person.id);
                    navigate(`/crm/${kind === "person" ? "people" : "companies"}/${row.original.id}`);
                  };
                  return (
                    <TableRow
                      key={row.id}
                      data-state={row.getIsSelected() ? "selected" : undefined}
                      className="cursor-pointer focus-visible:bg-muted/50 focus-visible:outline-none"
                      tabIndex={isOutreach || person ? 0 : undefined}
                      onClick={open}
                      onKeyDown={isOutreach || person ? (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); } } : undefined}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <TableCell key={cell.id} className={cn("max-w-[16rem]", compact && "py-1", CELL_WIDTH[cell.column.id])}>
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </TableCell>
                      ))}
                    </TableRow>
                  );
                })}
                {query.hasNextPage && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={colSpan} className="py-3 text-center">
                      <Button variant="ghost" size="sm" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
                        {query.isFetchingNextPage ? <><Loader2 className="animate-spin" /> Loading more</> : "Load more"}
                      </Button>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </table>
          </ScrollHint>
        )}

        {rows.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Showing {rows.length.toLocaleString()}{total !== null ? ` of ${total.toLocaleString()}` : ""} {noun}
            {!isOutreach && scopeActive && scopeName ? ` in ${scopeName}` : ""}
          </p>
        )}
      </div>
      {!isOutreach && kind === "person" && (() => {
        const idx = panelId ? rows.findIndex((r) => r.id === panelId) : -1;
        const step = (d: number) => {
          for (let i = idx + d; i >= 0 && i < rows.length; i += d) if (!(rows[i] as PersonRow).unlinked) return () => setPanelId(rows[i]!.id);
          return undefined;
        };
        return <PersonPanel personId={panelId} position={idx >= 0 ? { index: idx, count: total ?? rows.length } : undefined} onPrev={idx >= 0 ? step(-1) : undefined} onNext={idx >= 0 ? step(1) : undefined} onClose={() => setPanelId(null)} />;
      })()}
      {isOutreach && (
        <LeadModal
          row={openRow}
          rows={rows as PersonRow[]}
          total={total}
          hasMore={!!query.hasNextPage}
          onClose={() => setOpenId(null)}
          onNavigate={openRowModal}
        />
      )}
    </div>
  );
}
