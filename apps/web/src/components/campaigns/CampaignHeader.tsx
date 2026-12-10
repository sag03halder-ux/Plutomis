"use client";

import { AiCreatedBadge } from "@/components/copilot/AiCreatedBadge";
import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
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
import { Link } from "react-router-dom";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ChevronDown, MoreHorizontal, Trash2, CheckCircle2, ArrowLeft, Pencil, Pause, Play, Loader2, AlertTriangle } from "lucide-react";
import { CampaignStatusBadge, ReasonChip } from "./CampaignStatusBadge";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { usePageTitle } from "@/components/ds/page-title";
import { REASON_LABELS } from "@/lib/campaign-list";
import type { CampaignOverviewRow } from "@/lib/api/campaign-overview-api";

export interface Campaign {
  id: string;
  name: string;
  status: string;
  source_type: string;
  lead_sheet_id?: string;
  linkedin_account_id?: string;
  linkedin_account_ids?: string[];
  message_template?: string;
  follow_up_messages?: { delay: number; message: string }[];
  enable_react_to_post?: boolean;
  react_delay_days?: number;
  enable_endorse_skill?: boolean;
  endorse_delay_days?: number;
  enable_withdraw_request?: boolean;
  withdraw_delay_days?: number;
  schedule_timezone?: string;
  working_hours?: Record<string, { active: boolean; from: string; to: string }>;
  enable_ai_conversation?: boolean;
  total_leads?: number;
}

export interface CampaignAccount {
  id: string;
  account_name: string;
  profile_picture_url?: string;
  is_premium?: boolean;
  workspace_id?: string;
  linkedin_account_type?: string;
}

export function CampaignHeader({
  campaign,
  selectedAccounts = [],
  allAccounts = [],
  onAccountChange,
  onDeleteCampaign,
  overview,
  onRename,
  onToggleStatus,
  statusBusy = false,
  onStart,
  startBlockedBy = [],
  isStarting = false,
  onOpenTab,
}: {
  campaign: Campaign;
  selectedAccounts?: CampaignAccount[];
  allAccounts?: CampaignAccount[];
  onAccountChange?: (accountId: string) => void;
  onDeleteCampaign?: () => void;
  /** Today's sends and the reasons it is not sending, from GET /campaigns/overview (absent while it loads or if it failed). */
  overview?: CampaignOverviewRow;
  onRename?: (name: string) => void;
  onToggleStatus?: () => void;
  statusBusy?: boolean;
  onStart?: () => void;
  /** Labels of what still blocks Start; Start stays disabled and says why. */
  startBlockedBy?: string[];
  isStarting?: boolean;
  onOpenTab?: (tab: string) => void;
}) {
  usePageTitle(campaign.name || "Campaign");
  const isMultiAccount = selectedAccounts.length > 1;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [draftName, setDraftName] = useState(campaign.name || "");
  const status = String(campaign.status || "draft").toLowerCase();
  // The follow-up warning has its own banner on the page (with a button to fix it): not repeated here.
  const reasons = (overview?.reasons ?? []).filter((r) => r.code !== "no_follow_up");
  const alertReasons = reasons.filter((r) => r.severity !== "info");
  const infoReasons = reasons.filter((r) => r.severity === "info");

  const commitName = () => {
    const next = draftName.trim();
    setEditing(false);
    if (next && next !== campaign.name) onRename?.(next);
    else setDraftName(campaign.name || "");
  };

  // The people the campaign works on, counted from the leads (the overview); the stored counter on the row can lag behind.
  const leadTotal = overview?.lead_counts?.total ?? campaign.total_leads ?? 0;
  const sentLine = (() => {
    if (!overview || status !== "active") return null;
    const { invites } = overview.sent_today;
    const cap = overview.invite_capacity_today;
    return cap !== null ? `${invites} of ${cap} invites today` : `${invites} invites today`;
  })();
  const senderLine = isMultiAccount ? `Sends from ${selectedAccounts.length} LinkedIn accounts` : selectedAccounts[0]?.account_name ? `Sends from ${selectedAccounts[0].account_name}` : "No sender selected";

  return (
    <header className="mb-2 space-y-3">
      <Link to="/campaigns" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft className="size-3.5" /> Campaigns
      </Link>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {editing ? (
              <Input
                autoFocus
                value={draftName}
                maxLength={255}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={commitName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitName();
                  if (e.key === "Escape") {
                    setEditing(false);
                    setDraftName(campaign.name || "");
                  }
                }}
                aria-label="Campaign name"
                className="h-9 w-[min(28rem,80vw)] text-lg font-semibold"
              />
            ) : (
              <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight">{campaign.name || "New campaign"}</h1>
            )}
            {!editing && <AiCreatedBadge type="campaign" id={campaign.id} />}
            {!editing && onRename && (
              <Button variant="ghost" size="icon" className="size-8" aria-label="Rename campaign" onClick={() => { setDraftName(campaign.name || ""); setEditing(true); }}>
                <Pencil className="size-3.5" />
              </Button>
            )}
            <CampaignStatusBadge status={status} />
            {infoReasons.map((r) => (
              <ReasonChip key={r.code} reason={r} />
            ))}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {senderLine}
            {sentLine ? ` · ${sentLine}` : ""}
            {leadTotal > 0 ? ` · ${leadTotal.toLocaleString()} ${leadTotal === 1 ? "lead" : "leads"}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:justify-end">
          {allAccounts.length === 0 ? (
            <div className="text-sm text-muted-foreground">Loading accounts...</div>
          ) : (
            <Popover open={open} onOpenChange={setOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" className="h-9 w-[220px] justify-between gap-2" aria-label="Sender accounts">
                  <div className="flex items-center gap-2 truncate">
                    {isMultiAccount ? (
                      <div className="flex shrink-0 -space-x-2 overflow-hidden">
                        {selectedAccounts.slice(0, 3).map((acc) => (
                          <Initials key={acc.id} account={acc} className="size-6 ring-2 ring-background" />
                        ))}
                      </div>
                    ) : selectedAccounts[0] ? (
                      <Initials account={selectedAccounts[0]} className="size-6" />
                    ) : (
                      <span className="size-5 shrink-0 rounded-full bg-muted" />
                    )}
                    <span className="truncate">{isMultiAccount ? `${selectedAccounts.length} selected` : selectedAccounts[0]?.account_name || "Select accounts..."}</span>
                  </div>
                  <ChevronDown className="size-4 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[280px] p-0" align="end">
                <Command>
                  <CommandInput placeholder="Search accounts..." />
                  <CommandList>
                    <CommandEmpty>No accounts found.</CommandEmpty>
                    <CommandGroup>
                      {allAccounts.map((acc) => {
                        const isSelected = selectedAccounts.some((a) => a.id === acc.id);
                        return (
                          <CommandItem key={acc.id} onSelect={() => onAccountChange?.(acc.id)} className="cursor-pointer">
                            <div className="flex w-full flex-1 items-center gap-2">
                              <div className={`flex size-4 items-center justify-center rounded border ${isSelected ? "border-primary bg-primary" : "border-border"}`}>
                                {isSelected && <CheckCircle2 className="size-3 text-primary-foreground" />}
                              </div>
                              <Initials account={acc} className="size-6" />
                              <span className="flex-1 truncate">{acc.account_name}</span>
                            </div>
                          </CommandItem>
                        );
                      })}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          )}
          {status === "active" || status === "paused" ? (
            <Button className="h-9 gap-1.5" variant={status === "active" ? "outline" : "default"} onClick={onToggleStatus} disabled={statusBusy}>
              {statusBusy ? <Loader2 className="size-4 animate-spin" /> : status === "active" ? <Pause className="size-4" /> : <Play className="size-4" />}
              {status === "active" ? "Pause" : "Resume"}
            </Button>
          ) : status === "draft" && onStart ? (
            <Button className="h-9 gap-1.5" onClick={onStart} disabled={isStarting || startBlockedBy.length > 0} aria-describedby={startBlockedBy.length ? "start-blockers" : undefined}>
              {isStarting ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
              Start campaign
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-9" aria-label="More actions">
                <MoreHorizontal className="size-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onSelect={() => setDeleteOpen(true)} className="text-destructive focus:text-destructive">
                <Trash2 className="size-4" /> Delete campaign
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Campaign &amp; All Leads?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently delete the campaign "{campaign.name}" and all {leadTotal.toLocaleString()} associated {leadTotal === 1 ? "lead" : "leads"} from our servers.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onDeleteCampaign} className="bg-red-500 hover:bg-red-600">
              Delete Campaign &amp; Leads
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {status === "draft" && startBlockedBy.length > 0 && (
        <p id="start-blockers" className="text-sm text-muted-foreground">
          Start is waiting for: {startBlockedBy.join(", ")}.
        </p>
      )}
      {alertReasons.map((r) => (
        <div
          key={r.code}
          role="alert"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${
            r.severity === "danger"
              ? "border-red-600/30 bg-red-600/10 text-red-800 dark:border-red-400/30 dark:bg-red-400/10 dark:text-red-200"
              : "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
          }`}
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            <span>
              <strong className="font-semibold">{REASON_LABELS[r.code]}.</strong> {r.detail}
            </span>
          </span>
          {r.code === "no_leads" && (
            <Button variant="outline" size="sm" className="h-8" onClick={() => onOpenTab?.("audience")}>
              Open Audience
            </Button>
          )}
          {r.code === "stalled" && (
            <Button variant="outline" size="sm" className="h-8" onClick={() => onOpenTab?.("overview")}>
              See stuck leads
            </Button>
          )}
        </div>
      ))}
    </header>
  );
}

/** The account's picture, or its initials. Never a stock photo. */
function Initials({ account, className }: { account: CampaignAccount; className?: string }) {
  return <PersonAvatar name={account.account_name} src={account.profile_picture_url} className={className} />;
}

export function LeadSheetSelector({
  campaign,
  leadSheet: _leadSheet,
  leadSheets,
  onLeadSheetChange,
}: {
  campaign: Campaign;
  leadSheet?: any;
  leadSheets?: any[];
  onLeadSheetChange?: (newLeadSheetId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const selectedSheet = leadSheets?.find(
    (s) => s.id === campaign.lead_sheet_id,
  );

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Lead Sheet</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-3">
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className="min-w-0 flex-1 justify-between sm:max-w-md"
                disabled={campaign.status !== "draft"}
              >
                <span className="truncate">
                  {campaign.lead_sheet_id && selectedSheet
                    ? `${selectedSheet.name} (${selectedSheet.lead_count || 0} leads)`
                    : "No lead sheet selected"}
                </span>
                <ChevronDown className="w-4 h-4 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
              <Command>
                <CommandInput
                  placeholder="Search lead sheets..."
                  value={search}
                  onValueChange={setSearch}
                />
                <CommandList>
                  <CommandEmpty>No lead sheets found.</CommandEmpty>
                  <CommandGroup>
                    <CommandItem
                      onSelect={() => {
                        onLeadSheetChange?.(null);
                        setOpen(false);
                      }}
                    >
                      <span>No lead sheet</span>
                    </CommandItem>
                    {(leadSheets || []).map((sheet) => (
                      <CommandItem
                        key={sheet.id}
                        onSelect={() => {
                          onLeadSheetChange?.(sheet.id);
                          setOpen(false);
                        }}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span>{sheet.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {sheet.lead_count || 0} leads
                          </span>
                        </div>
                      </CommandItem>
                    ))}
                    <CommandItem
                      onSelect={() => {
                        setOpen(false);
                      }}
                    >
                      <span className="text-primary">+ Create New Lead Sheet</span>
                    </CommandItem>
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          {campaign.lead_sheet_id && selectedSheet && (
            <Button variant="outline">View Lead Sheet</Button>
          )}
        </div>
        {campaign.status !== "draft" && (
          <p className="text-xs text-muted-foreground mt-2">
            Lead sheet cannot be changed after campaign is started.
          </p>
        )}
      </CardContent>
    </Card>
  );
}