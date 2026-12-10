"use client";

import { useState } from "react";
import { Users, ChevronDown, Trash2, Loader2, Search, X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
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
import { leadsApi } from "@/lib/api/leads-api";
import { toast } from "sonner";
import LeadAvatar from "@/components/leads/LeadAvatar";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { leadStatusTone } from "./audience/lead-status-tone";
import { AudienceEmptyState, AudienceRowsSkeleton } from "./audience/AudienceEmptyState";
import { cn } from "@/lib/utils";

interface SimpleAudienceTabProps {
  leads: any[];
  campaign?: { id?: string; lead_count?: number; total_leads?: number };
  onUpdate?: (updater: any) => void;
  onLeadsDeleted?: () => void;
  isLoading?: boolean;
}

/** The words for each status (the tone comes from `leadStatusTone`). Unknown statuses are shown as they are. */
const statusMap: Record<string, string> = {
  pending: "Pending",
  initialized: "Initialized",
  viewing_profile: "Viewing Profile",
  profile_viewed: "Profile Viewed",
  sending_connection: "Sending Connection",
  connection_sent: "Connection Sent",
  accepted: "Accepted",
  sending_message: "Sending Message",
  reacting_to_post: "Reacting to Post",
  endorsing_skill: "Endorsing Skill",
  completed: "Completed",
  declined: "Declined",
  replied: "Replied",
  bounced: "Bounced",
  withdrawn: "Withdrawn",
  cancelled: "Cancelled",
  sending_inmail: "Sending InMail",
};

export default function SimpleAudienceTab({
  leads,
  campaign,
  onLeadsDeleted,
  isLoading = false,
}: SimpleAudienceTabProps) {
  const [selectedLeads, setSelectedLeads] = useState<Set<string>>(new Set());
  const [selectAllMode, setSelectAllMode] = useState<null | "page" | "total">(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const displayLeads = searchQuery.trim()
    ? leads.filter((lead) => {
        const q = searchQuery.toLowerCase();
        const name = (lead.name || "").toLowerCase();
        const headline = (lead.headline || "").toLowerCase();
        const profileUrl = (lead.profile_url || lead.profileUrl || "").toLowerCase();
        const email = (lead.email || "").toLowerCase();
        const company = (lead.company || lead.currentCompany || "").toLowerCase();
        return (
          name.includes(q) ||
          headline.includes(q) ||
          profileUrl.includes(q) ||
          email.includes(q) ||
          company.includes(q)
        );
      })
    : leads;

  const handleSelectLead = (leadId: string) => {
    setSelectedLeads((prev) => {
      const newSelection = new Set(prev);
      if (newSelection.has(leadId)) {
        newSelection.delete(leadId);
      } else {
        newSelection.add(leadId);
      }
      if (selectAllMode !== null && newSelection.size < displayLeads.length) {
        setSelectAllMode(null);
      }
      return newSelection;
    });
  };

  const handleSelectAllPage = () => {
    if (selectAllMode === "total") {
      setSelectedLeads(new Set());
      setSelectAllMode(null);
    } else if (
      selectAllMode === "page" &&
      selectedLeads.size === displayLeads.length
    ) {
      setSelectedLeads(new Set());
      setSelectAllMode(null);
    } else {
      const pageIds = displayLeads.map((lead) => lead.id);
      setSelectedLeads(new Set(pageIds));
      setSelectAllMode("page");
    }
  };

  const handleSelectAllTotal = () => {
    if (selectAllMode === "total") {
      setSelectedLeads(new Set());
      setSelectAllMode(null);
    } else {
      const allIds = leads.map((lead) => lead.id);
      setSelectedLeads(new Set(allIds));
      setSelectAllMode("total");
    }
  };

  const clearSearch = () => {
    setSearchQuery("");
    if (selectAllMode === "total" || selectAllMode === "page") {
      const allIds = leads.map((lead) => lead.id);
      setSelectedLeads(new Set(allIds));
      setSelectAllMode("total");
    } else {
      const currentIds = new Set(leads.map((l) => l.id));
      const filteredSelection = new Set(
        [...selectedLeads].filter((id) => currentIds.has(id)),
      );
      setSelectedLeads(filteredSelection);
    }
  };

  const handleDeleteSelected = async () => {
    if (!campaign?.id) return;
    setIsDeleting(true);
    try {
      let leadIdsToDelete: string[] = [];
      if (selectAllMode === "total") {
        leadIdsToDelete = displayLeads.map((l) => l.id);
      } else {
        leadIdsToDelete = Array.from(selectedLeads);
      }
      if (leadIdsToDelete.length === 0) {
        setIsDeleting(false);
        setShowDeleteConfirm(false);
        return;
      }

      const { error } = await leadsApi.bulkDelete({
        lead_sheet_id: campaign.id,
        lead_ids: leadIdsToDelete,
      });

      if (error) {
        toast.error("Delete failed", { description: error.message });
        return;
      }

      setSelectedLeads(new Set());
      setSelectAllMode(null);
      if (searchQuery) clearSearch();
      toast.success(`${leadIdsToDelete.length} leads deleted`);
      if (onLeadsDeleted) onLeadsDeleted();
    } catch (err: any) {
      toast.error("Delete failed", { description: err?.message });
    } finally {
      setIsDeleting(false);
      setShowDeleteConfirm(false);
    }
  };

  if (!campaign) {
    return (
      <div className="text-center py-10 text-muted-foreground">
        Lead sheet not loaded.
      </div>
    );
  }

  const displayCount = selectAllMode === "total" ? displayLeads.length : selectedLeads.size;

  return (
    <>
      <section aria-label="Audience" className="mt-8 min-w-0 rounded-xl border bg-card text-card-foreground">
        <header className="space-y-4 p-4 md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <h3 className="text-base font-semibold leading-6">
              <span>
                Audience ({displayLeads.length})
                {searchQuery && ` (filtered from ${leads.length})`}
              </span>
            </h3>
            {displayLeads.length > 0 && (
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={selectAllMode === "page" && selectedLeads.size === displayLeads.length}
                    onCheckedChange={handleSelectAllPage}
                    id="select-all-leads"
                  />
                  <label htmlFor="select-all-leads" className="cursor-pointer max-sm:py-3">
                    Select All {displayLeads.length}
                  </label>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="h-9 max-sm:h-11" disabled={isDeleting}>
                      {isDeleting ? (
                        <>
                          <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                          Deleting...
                        </>
                      ) : (
                        <>
                          Actions <ChevronDown aria-hidden />
                        </>
                      )}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={handleSelectAllTotal}>
                      <Checkbox
                        checked={selectAllMode === "total" && selectedLeads.size === leads.length}
                        className="mr-2"
                        onCheckedChange={handleSelectAllTotal}
                      />
                      Select All {leads.length}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => setShowDeleteConfirm(true)}
                      className="text-destructive focus:text-destructive"
                      disabled={displayCount === 0}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      Delete Selected ({displayCount})
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>
          {leads.length > 0 && (
            <div className="relative max-w-md">
              <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search leads by name, headline, profile URL, email, company..."
                aria-label="Search leads"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-10 pl-9 pr-10 max-sm:h-11"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={clearSearch}
                  aria-label="Clear search"
                  className="absolute right-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:size-10"
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </div>
          )}
        </header>
        <div className="border-t">
          {isLoading ? (
            <div aria-busy="true" aria-label="Loading leads">
              <AudienceRowsSkeleton />
            </div>
          ) : displayLeads.length === 0 ? (
            <AudienceEmptyState icon={searchQuery ? <Search /> : <Users />} title={searchQuery ? "No leads match your search" : "No leads imported yet"}>
              {searchQuery ? "Try adjusting your search terms" : "Go to the Targeting tab to search and import leads for this lead sheet."}
            </AudienceEmptyState>
          ) : (
            <ul className="divide-y">
              {displayLeads.map((lead: any) => {
                const checked = selectAllMode === "total" || selectedLeads.has(lead.id);
                return (
                  <li
                    key={lead.id}
                    className={cn("flex min-w-0 items-center gap-3 px-4 py-3 transition-colors md:px-5", checked ? "bg-primary/5" : "hover:bg-accent/50")}
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center max-sm:size-8">
                      <Checkbox checked={checked} onCheckedChange={() => handleSelectLead(lead.id)} aria-label={`Select ${lead.name || "lead"}`} />
                    </span>
                    <LeadAvatar name={lead.name || ""} src={lead.profile_picture_url || lead.profilePictureUrl} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{lead.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{lead.headline || lead.title}</p>
                    </div>
                    <StatusBadge tone={leadStatusTone(lead.status)} className="shrink-0">
                      {statusMap[lead.status] || lead.status || "Pending"}
                    </StatusBadge>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Selected Leads</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete {displayCount} lead
              {displayCount > 1 ? "s" : ""}? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteSelected}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin motion-reduce:animate-none" aria-hidden />
                  Deleting...
                </>
              ) : (
                "Delete"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
