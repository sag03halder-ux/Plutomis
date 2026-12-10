"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Users,
  ChevronDown,
  Loader2,
  Search,
  X,
  Trash2,
  Square,
  EyeOff,
  Eye,
} from "lucide-react";
import { toast } from "sonner";
import { leadsApi } from "@/lib/api/leads-api";
import type { Campaign } from "./CampaignHeader";
import LeadAvatar from "@/components/leads/LeadAvatar";
import LeadScore from "@/components/leads/LeadScore";
import { statusLabel } from "@/lib/lead-status";
import { InlineNotice } from "./targeting/InlineNotice";
import { LeadStatusChip } from "./audience/LeadStatusChip";
import { AudienceEmptyState, AudienceRowsSkeleton } from "./audience/AudienceEmptyState";
import { cn } from "@/lib/utils";

interface Lead {
  id: string;
  name: string;
  headline: string;
  profile_picture_url?: string;
  status: string;
  total_score?: number;
  score_grade?: string;
}

/** Most advanced first (mirrors the backend's progression ranking). */
const STATUS_ORDER = [
  "completed", "replied", "messaged", "sending_message", "accepted", "connection_sent", "sending_connection",
  "viewing_profile", "reacting_to_post", "endorsing_skill", "initialized", "pending",
  "declined", "failed", "withdrawn", "paused", "archived", "bounced", "cancelled", "ignored",
];
const statusRank = (status: string) => {
  const i = STATUS_ORDER.indexOf(status);
  return i === -1 ? STATUS_ORDER.length : i;
};

export default function AudienceTab({
  leads = [],
  totalLeads = 0,
  hasMore = false,
  onLoadMore,
  isLoading = false,
  leadsSortBy = "progression",
  setLeadsSortBy = () => {},
  statusFilter = "all",
  onStatusFilterChange = () => {},
  search = "",
  onSearchChange = () => {},
  statusCounts = {},
  error = null,
  onRetry,
  onOpenLead,
  leadSheetId,
  leadSheetName,
  onLeadsChanged,
}: {
  campaign?: Campaign;
  leads?: Lead[];
  totalLeads?: number;
  /** More leads exist on the server than are loaded; the list asks for them as it is scrolled. */
  hasMore?: boolean;
  onLoadMore?: () => void;
  isLoading?: boolean;
  leadsSortBy?: string;
  setLeadsSortBy?: (sort: string) => void;
  statusFilter?: string;
  onStatusFilterChange?: (status: string) => void;
  search?: string;
  onSearchChange?: (search: string) => void;
  /** All-time leads per status for this audience (independent of the filter and search). */
  statusCounts?: Record<string, number>;
  error?: string | null;
  onRetry?: () => void;
  /** Open the full lead view for a row. */
  onOpenLead?: (lead: Lead) => void;
  /** The lead sheet this audience comes from: bulk actions act on its leads. */
  leadSheetId?: string;
  leadSheetName?: string;
  /** Called after a bulk action (delete / ignore / stop ignoring) so the page can reload the list and the counts. */
  onLeadsChanged?: () => void;
}) {
  const [selectedLeads, setSelectedLeads] = useState<Set<string>>(new Set());
  // true: the selection is EVERY lead matching the current filter and search, not just the loaded ones ("select all 217")
  const [allMatching, setAllMatching] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isActing, setIsActing] = useState(false);
  const [searchInput, setSearchInput] = useState(search);
  const listRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const allCount = Object.values(statusCounts).reduce((a, b) => a + b, 0);
  const filtersActive = statusFilter !== "all" || search.trim() !== "";

  // A different filter / search / sort is a different list: drop the selection.
  useEffect(() => {
    setSelectedLeads(new Set());
    setAllMatching(false);
  }, [statusFilter, search, leadsSortBy]);

  // Load the next batch when the end of the list scrolls into view. The observer is rebuilt after
  // every batch so a list that still does not fill the box keeps loading; it stops on an error
  // (the Retry button resumes) so a failing request is not hammered.
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || isLoading || error || !onLoadMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore();
      },
      { root: listRef.current, rootMargin: "0px 0px 200px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMore, isLoading, error, leads.length]);

  // Keep the box in step when the search is cleared from outside (Clear filters).
  useEffect(() => {
    setSearchInput(search);
  }, [search]);

  // Search as you type, but only ask the server once typing pauses.
  useEffect(() => {
    if (searchInput === search) return;
    const t = setTimeout(() => onSearchChange(searchInput), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const clearFilters = () => {
    setSearchInput("");
    onSearchChange("");
    onStatusFilterChange("all");
  };

  const handleSelectLead = (leadId: string) => {
    setAllMatching(false);
    setSelectedLeads((prev) => {
      const newSelection = new Set(prev);
      if (newSelection.has(leadId)) {
        newSelection.delete(leadId);
      } else {
        newSelection.add(leadId);
      }
      return newSelection;
    });
  };

  const handleSelectAll = () => {
    setAllMatching(false);
    if (selectedLeads.size === leads.length) {
      setSelectedLeads(new Set());
    } else {
      setSelectedLeads(new Set(leads.map((lead) => lead.id)));
    }
  };

  // How many leads the next action touches: everything that matches, or the ticked ones.
  const selectedCount = allMatching ? totalLeads : selectedLeads.size;
  const matchingLabel = filtersActive ? "matching this filter" : "in this audience";

  const runBulkAction = async (action: "delete" | "ignore" | "unignore") => {
    if (!leadSheetId || selectedCount === 0) return;
    const isDelete = action === "delete";
    isDelete ? setIsDeleting(true) : setIsActing(true);
    try {
      const { data, error: actionError } = await leadsApi.bulkAction({
        lead_sheet_id: leadSheetId,
        action,
        ...(allMatching
          ? { all_matching: { ...(statusFilter !== "all" ? { status: statusFilter } : {}), ...(search.trim() ? { q: search.trim() } : {}) } }
          : { lead_ids: Array.from(selectedLeads) }),
      });
      if (actionError) {
        toast.error(isDelete ? "Delete failed" : "Action failed", { description: actionError.message });
        return;
      }
      const n = data?.affected_count ?? selectedCount;
      const noun = n === 1 ? "lead" : "leads";
      setSelectedLeads(new Set());
      setAllMatching(false);
      setShowDeleteConfirm(false);
      if (action === "delete") toast.success(`${n} ${noun} deleted`);
      else if (action === "ignore") toast.success(`${n} ${noun} ignored`, { description: "The campaign will skip them until you stop ignoring them." });
      else toast.success(`${n} ${noun} back in the campaign`);
      onLeadsChanged?.();
    } catch (err: any) {
      toast.error(isDelete ? "Delete failed" : "Action failed", { description: err?.message || "Try again in a minute." });
    } finally {
      setIsDeleting(false);
      setIsActing(false);
    }
  };

  const hasToolbar = allCount > 0 || filtersActive;
  const allLoadedSelected = leads.length > 0 && selectedLeads.size === leads.length;

  return (
    <section aria-label="Audience" className="mt-8 min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="space-y-4 p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <h3 className="text-base font-semibold leading-6">
              Audience ({filtersActive ? `${totalLeads} of ${allCount || totalLeads}` : allCount || totalLeads})
            </h3>
            <p className="text-sm text-muted-foreground">The people this campaign reaches, and where each one is.</p>
          </div>
          {(leads.length > 0 || filtersActive) && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Sort by:</span>
                <Select value={leadsSortBy} onValueChange={setLeadsSortBy}>
                  <SelectTrigger className="h-9 w-[10.5rem] text-sm max-sm:h-11" aria-label="Sort leads">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="progression">Progression</SelectItem>
                    <SelectItem value="score">Lead score</SelectItem>
                    <SelectItem value="name">Name (A–Z)</SelectItem>
                    <SelectItem value="recent">Recently updated</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {leads.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="h-9 max-sm:h-11" disabled={isDeleting || isActing}>
                      {isActing ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                      Actions{selectedCount > 0 ? ` (${selectedCount})` : ""} <ChevronDown aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => runBulkAction("ignore")} disabled={selectedCount === 0 || !leadSheetId}>
                      <EyeOff className="w-4 h-4 mr-2" />
                      Ignore selected ({selectedCount})
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => runBulkAction("unignore")} disabled={selectedCount === 0 || !leadSheetId}>
                      <Eye className="w-4 h-4 mr-2" />
                      Stop ignoring selected ({selectedCount})
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => {
                        setSelectedLeads(new Set());
                        setAllMatching(false);
                      }}
                      disabled={selectedCount === 0}
                    >
                      <Square className="w-4 h-4 mr-2" />
                      Clear selection
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => setShowDeleteConfirm(true)}
                      disabled={selectedCount === 0 || !leadSheetId}
                      className="text-destructive focus:text-destructive"
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      Delete selected ({selectedCount})
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )}
        </div>

        {hasToolbar && (
          <div className="space-y-3">
            <div className="relative max-w-md">
              <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search name, headline or company"
                className="h-10 pl-9 pr-10 text-sm max-sm:h-11"
                aria-label="Search leads"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    onSearchChange("");
                  }}
                  className="absolute right-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:size-10"
                  aria-label="Clear search"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
              <StatusFilterButton active={statusFilter === "all"} count={allCount} onClick={() => onStatusFilterChange("all")}>
                All
              </StatusFilterButton>
              {Object.entries(statusCounts)
                .filter(([status, n]) => n > 0 || status === statusFilter)
                .sort(([a], [b]) => statusRank(a) - statusRank(b))
                .map(([status, n]) => (
                  <StatusFilterButton
                    key={status}
                    active={statusFilter === status}
                    count={n}
                    onClick={() => onStatusFilterChange(statusFilter === status ? "all" : status)}
                  >
                    {statusLabel(status)}
                  </StatusFilterButton>
                ))}
            </div>
          </div>
        )}
      </header>

      {selectedCount > 0 && (
        <div role="region" aria-label="Selection" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-primary/5 px-4 py-2.5 md:px-5">
          <p className="text-sm font-medium tabular-nums" aria-live="polite">
            {selectedCount.toLocaleString("en-US")} selected
          </p>
          {leads.length > 0 && selectedLeads.size === leads.length && totalLeads > leads.length && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" role="status" data-testid="select-all-banner">
              {allMatching ? (
                <>
                  <span>
                    All <strong>{totalLeads}</strong> leads {matchingLabel} are selected.
                  </span>
                  <button
                    type="button"
                    className="rounded-sm font-medium text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11"
                    onClick={() => {
                      setAllMatching(false);
                      setSelectedLeads(new Set());
                    }}
                  >
                    Clear selection
                  </button>
                </>
              ) : (
                <>
                  <span>
                    All <strong>{leads.length}</strong> loaded leads are selected.
                  </span>
                  <button
                    type="button"
                    className="rounded-sm font-medium text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11"
                    onClick={() => setAllMatching(true)}
                  >
                    Select all {totalLeads} leads {matchingLabel}
                  </button>
                </>
              )}
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto max-sm:h-11"
            onClick={() => {
              setSelectedLeads(new Set());
              setAllMatching(false);
            }}
          >
            <X aria-hidden /> Deselect all
          </Button>
        </div>
      )}

      <div className="border-t">
        {error && (
          <div className="p-4 pb-0 md:px-5">
            <InlineNotice
              tone="danger"
              action={
                onRetry ? (
                  <Button variant="outline" size="sm" onClick={onRetry} className="max-sm:h-11">
                    Retry
                  </Button>
                ) : undefined
              }
            >
              {error}
            </InlineNotice>
          </div>
        )}
        {leads.length === 0 ? (
          error ? null : isLoading ? (
            <div aria-busy="true">
              <p className="px-5 pt-4 text-sm text-muted-foreground">Loading leads…</p>
              <AudienceRowsSkeleton />
            </div>
          ) : filtersActive ? (
            <AudienceEmptyState
              icon={<Search />}
              title="No leads match"
              action={
                <Button variant="outline" size="sm" onClick={clearFilters} className="max-sm:h-11">
                  Clear filters
                </Button>
              }
            >
              Try a different status or search.
            </AudienceEmptyState>
          ) : (
            <AudienceEmptyState icon={<Users />} title="No leads imported yet">
              Go to the Targeting tab to search and import leads for this campaign.
            </AudienceEmptyState>
          )
        ) : (
          <>
            <div className="flex items-center gap-3 border-b bg-muted/30 px-4 py-2 md:px-5">
              <Checkbox
                checked={allMatching || allLoadedSelected}
                onCheckedChange={handleSelectAll}
                id="select-all-leads"
              />
              <label htmlFor="select-all-leads" className="cursor-pointer text-xs font-medium text-muted-foreground max-sm:py-3">
                Select all loaded
              </label>
              <span aria-hidden className="ml-auto hidden w-12 text-right text-xs text-muted-foreground sm:block">Score</span>
              <span aria-hidden className="hidden w-28 text-xs text-muted-foreground sm:block">Status</span>
            </div>
            <div ref={listRef} className="max-h-[65vh] overflow-y-auto" data-testid="audience-lead-list">
              <ul className="divide-y">
                {leads.map((lead) => (
                  <li key={lead.id}>
                    <div
                      role={onOpenLead ? "button" : undefined}
                      tabIndex={onOpenLead ? 0 : undefined}
                      aria-label={onOpenLead ? `Open ${lead.name}` : undefined}
                      onClick={() => onOpenLead?.(lead)}
                      onKeyDown={(e) => {
                        if (onOpenLead && (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                          e.preventDefault();
                          onOpenLead(lead);
                        }
                      }}
                      className={cn(
                        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 transition-colors sm:flex-nowrap md:px-5",
                        selectedLeads.has(lead.id) ? "bg-primary/5" : "hover:bg-accent/50",
                        onOpenLead && "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      )}
                    >
                      {/* the checkbox selects; it must not also open the lead */}
                      <span onClick={(e) => e.stopPropagation()} className="flex size-6 shrink-0 items-center justify-center max-sm:size-8">
                        <Checkbox
                          checked={selectedLeads.has(lead.id)}
                          onCheckedChange={() => handleSelectLead(lead.id)}
                          aria-label={`Select ${lead.name}`}
                        />
                      </span>
                      <LeadAvatar name={lead.name} src={lead.profile_picture_url} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{lead.name}</p>
                        <p className="line-clamp-2 break-words text-xs text-muted-foreground">{lead.headline}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:pl-[3.5rem] sm:gap-3">
                        <span className="flex sm:w-12 sm:justify-end">
                          <LeadScore score={lead.total_score} grade={lead.score_grade} />
                        </span>
                        <span className="flex sm:w-28">
                          <LeadStatusChip status={lead.status} />
                        </span>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
              {hasMore && (
                <div ref={sentinelRef} className="flex items-center justify-center border-t py-3 text-xs text-muted-foreground">
                  {isLoading ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> Loading more leads…
                    </span>
                  ) : error ? null : (
                    <Button variant="ghost" size="sm" onClick={onLoadMore} className="max-sm:h-11">
                      Load more
                    </Button>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {totalLeads > 0 && (
          <div className="border-t px-4 py-3 text-sm tabular-nums text-muted-foreground md:px-5" data-testid="audience-showing">
            Showing {leads.length} of {totalLeads} leads
            {hasMore ? " · scroll for more" : ""}
          </div>
        )}
      </div>

      <AlertDialog open={showDeleteConfirm} onOpenChange={(open) => !isDeleting && setShowDeleteConfirm(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {allMatching ? `all ${selectedCount}` : selectedCount} {selectedCount === 1 ? "lead" : "leads"}{allMatching ? ` ${matchingLabel}` : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They are removed from the lead sheet{leadSheetName ? ` "${leadSheetName}"` : ""}, so every campaign that uses this sheet loses them.
              This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                runBulkAction("delete");
              }}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting ? <Loader2 className="w-4 h-4 mr-2 animate-spin motion-reduce:animate-none" aria-hidden /> : <Trash2 className="w-4 h-4 mr-2" aria-hidden />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** One status filter: a pill with its count. Pressed when it is the active filter. */
function StatusFilterButton({ active, count, onClick, children }: { active: boolean; count: number; onClick: () => void; children: React.ReactNode }) {
  return (
    <Button
      type="button"
      variant={active ? "default" : "outline"}
      size="sm"
      aria-pressed={active}
      className="h-8 rounded-full px-3 text-xs max-sm:h-11 max-sm:px-4"
      onClick={onClick}
    >
      {children}
      <span className="ml-1.5 tabular-nums opacity-80">{count}</span>
    </Button>
  );
}
