"use client";

import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Plus, Crown, Lock } from "lucide-react";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { Tag } from "@/components/ds/StatusBadge";
import { InlineNotice } from "./flow/FlowParts";
import { getLeadSheetTypeLabel } from "@/lib/leadSheetType";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { leadsApi } from "@/lib/api/leads-api";
import { accountsApi } from "@/lib/api/accounts-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";

// ---------------------------------------------------------------------------
// Lead sheet multi-account support (matches agency-site rule)
// ---------------------------------------------------------------------------
const LEAD_SHEET_MULTI_ACCOUNT_SUPPORT: Record<string, boolean> = {
  linkedin_search: true,
  sales_navigator: true,
  icp_daily: true,
  linkedin_url_search: true,
  url_search: true,
  post_engagers: true,
  feed_automation: true,
  custom_list: true,
  recruit_job: true,
  existing_connections: false,
  incoming_invitations: false,
  sent_connection_requests: false,
};

function supportsMultiAccount(sheetType: string | null | undefined): boolean {
  if (!sheetType) return true;
  return LEAD_SHEET_MULTI_ACCOUNT_SUPPORT[sheetType] ?? false;
}

interface LinkedInAccountOption {
  id: string;
  account_name: string;
  profile_picture_url?: string;
  is_premium?: boolean;
  status?: string;
}

interface LeadSheetOption {
  id: string;
  name: string;
  lead_count?: number;
  type?: string;
  source_type?: string;
  linkedin_account_id?: string;
}

export interface CreateCampaignModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (campaignId: string) => void;
  accounts?: LinkedInAccountOption[]; // optional pre-loaded
  leadSheets?: LeadSheetOption[];     // optional pre-loaded
  /** Opens with this list chosen and this name filled in (a Recruit job starts a sequence on its own list). */
  initialLeadSheetId?: string;
  initialName?: string;
}

export function CreateCampaignModal({
  isOpen,
  onClose,
  onSuccess,
  accounts: accountsProp,
  leadSheets: leadSheetsProp,
  initialLeadSheetId,
  initialName,
}: CreateCampaignModalProps) {
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();

  // Form state
  const [name, setName] = useState(initialName ?? "");
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [selectedLeadSheetId, setSelectedLeadSheetId] = useState(initialLeadSheetId ?? "");

  // Data state
  const [accounts, setAccounts] = useState<LinkedInAccountOption[]>(accountsProp || []);
  const [leadSheets, setLeadSheets] = useState<LeadSheetOption[]>(leadSheetsProp || []);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [loadingLeadSheets, setLoadingLeadSheets] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // ---------------------------------------------------------------------------
  // Derived state
  // ---------------------------------------------------------------------------
  const selectedAccounts = useMemo(
    () => accounts.filter((acc) => selectedAccountIds.includes(acc.id)),
    [accounts, selectedAccountIds],
  );

  const selectedLeadSheet = useMemo(
    () => leadSheets.find((s) => s.id === selectedLeadSheetId) || null,
    [leadSheets, selectedLeadSheetId],
  );

  const sheetType = useMemo(
    () => selectedLeadSheet?.source_type || selectedLeadSheet?.type || null,
    [selectedLeadSheet],
  );

  const isMultiAccountSupported = useMemo(
    () => supportsMultiAccount(sheetType),
    [sheetType],
  );

  const INBOUND_TYPES = [
    "incoming_invitations",
    "sent_connection_requests",
    "existing_connections",
  ];
  const isInboundType = (t: string | null | undefined) =>
    !!t && INBOUND_TYPES.includes(t);

  const isLockedInbound =
    !!selectedLeadSheet && isInboundType(sheetType);

  // ---------------------------------------------------------------------------
  // Load accounts when modal opens (if not provided via props)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!isOpen || !workspaceId) return;
    if (accountsProp && accountsProp.length > 0) {
      setAccounts(accountsProp);
      return;
    }
    setLoadingAccounts(true);
    accountsApi
      .listLinkedInAccounts({ workspace_id: workspaceId })
      .then(({ data }) => {
        if (data) {
          setAccounts(
            (data as any[]).filter(
              (acc) => acc.status === "active" && acc.workspace_id === workspaceId,
            ),
          );
        }
      })
      .finally(() => setLoadingAccounts(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, workspaceId]);

  // ---------------------------------------------------------------------------
  // Load lead sheets when modal opens (if not provided via props)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!isOpen || !workspaceId) return;
    if (leadSheetsProp && leadSheetsProp.length > 0) {
      setLeadSheets(leadSheetsProp);
      return;
    }
    setLoadingLeadSheets(true);
    leadsApi
      .listLeadSheets(workspaceId)
      .then(({ data }) => {
        if (data) setLeadSheets(data as any[]);
      })
      .finally(() => setLoadingLeadSheets(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, workspaceId]);

  // ---------------------------------------------------------------------------
  // Reset state on open/close + auto-select single account
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!isOpen) {
      setName("");
      setSelectedAccountIds([]);
      setSelectedLeadSheetId("");
      setIsSubmitting(false);
      return;
    }
    // Auto-select if only one account exists
    if (accounts.length === 1 && selectedAccountIds.length === 0) {
      setSelectedAccountIds([accounts[0].id]);
    }
  }, [isOpen, accounts, selectedAccountIds]);

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------
  const handleLeadSheetSelect = (leadSheetId: string) => {
    setSelectedLeadSheetId(leadSheetId);

    // Auto-select account for inbound sheet types
    const sheet = leadSheets.find((s) => s.id === leadSheetId);
    if (sheet) {
      const t = sheet.type || sheet.source_type;
      if (isInboundType(t) && sheet.linkedin_account_id) {
        setSelectedAccountIds([sheet.linkedin_account_id]);
      }
    }
  };

  const toggleAccount = (accountId: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(accountId)
        ? prev.filter((id) => id !== accountId)
        : [...prev, accountId],
    );
  };

  const handleCreateNewLeadSheet = () => {
    onClose();
    navigate("/lists?new=true");
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!name.trim()) {
      toast.error("Campaign name is required");
      return;
    }
    if (selectedAccountIds.length === 0) {
      toast.error("Please select at least one LinkedIn account");
      return;
    }
    if (!workspaceId) {
      toast.error("Could not determine workspace. Please try again.");
      return;
    }

    setIsSubmitting(true);

    const { data, error } = await campaignsApi.create({
      workspace_id: workspaceId,
      name: name.trim(),
      linkedin_account_id: selectedAccountIds[0],
      linkedin_account_ids: selectedAccountIds,
      status: "draft",
      lead_sheet_id: selectedLeadSheetId || null,
      total_leads: selectedLeadSheet?.lead_count || 0,
      sent_count: 0,
      accepted_count: 0,
      source_type: sheetType,
      lead_sheet_type: sheetType,
    } as any);

    setIsSubmitting(false);

    if (error || !data) {
      toast.error("Failed to create campaign", {
        description: error?.message || "Unknown error",
      });
      return;
    }

    toast.success("Campaign created successfully!");
    if (onSuccess) onSuccess((data as any).id);
    onClose();
  };

  // ---------------------------------------------------------------------------
  // Render — disabled state
  // ---------------------------------------------------------------------------
  const canSubmit =
    name.trim().length > 0 &&
    selectedAccountIds.length > 0 &&
    !isSubmitting;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          "max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0",
          "sm:max-h-[90vh] sm:max-w-2xl sm:rounded-xl",
        )}
      >
        <DialogHeader className="shrink-0 border-b px-4 py-4 pr-12 text-left sm:px-6">
          <DialogTitle className="text-lg font-semibold tracking-tight">Create New Campaign</DialogTitle>
          <DialogDescription>Set up a new outreach campaign. You can configure targeting, messaging, and scheduling after creation.</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6">
            {/* 1. Campaign name */}
            <section className="grid gap-2">
              <div className="flex items-center gap-2">
                <FormStep n={1} />
                <Label htmlFor="campaign-name" className="text-sm font-medium">
                  Campaign Name <Required />
                </Label>
              </div>
              <Input
                id="campaign-name"
                placeholder="e.g., Tech Founders Q1 Outreach"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={isSubmitting}
                maxLength={50}
                autoFocus
                aria-describedby="campaign-name-count"
                className="h-11 sm:h-9"
              />
              <div id="campaign-name-count" className="text-right text-xs tabular-nums text-muted-foreground">
                {name.length}/50
              </div>
            </section>

            {/* 2. LinkedIn account(s) */}
            <section className="grid gap-2" aria-labelledby="campaign-sender-label">
              <div className="flex items-center gap-2">
                <FormStep n={2} />
                <Label id="campaign-sender-label" className="text-sm font-medium">
                  LinkedIn Account
                  {isMultiAccountSupported && accounts.length > 1 ? "s" : ""} <Required />
                </Label>
              </div>

              {isLockedInbound ? (
                // Inbound types: locked read-only display
                <div className="flex items-center gap-3 rounded-lg border bg-muted/40 p-3">
                  {selectedAccounts[0] ? (
                    <>
                      <PersonAvatar name={selectedAccounts[0].account_name} src={selectedAccounts[0].profile_picture_url} className="size-8" />
                      <span className="text-sm font-medium">{selectedAccounts[0].account_name}</span>
                      <Tag className="ml-auto">
                        <Lock className="size-3" aria-hidden /> Locked
                      </Tag>
                    </>
                  ) : (
                    <span className="text-sm text-muted-foreground">No account linked to lead sheet</span>
                  )}
                </div>
              ) : !isMultiAccountSupported ? (
                // Single-account support
                <Select value={selectedAccountIds[0] || ""} onValueChange={(v) => setSelectedAccountIds([v])} disabled={isSubmitting || loadingAccounts}>
                  <SelectTrigger className="h-11 sm:h-9" aria-labelledby="campaign-sender-label">
                    <SelectValue placeholder="Select account..." />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((acc) => (
                      <SelectItem key={acc.id} value={acc.id}>
                        <div className="flex items-center gap-2">
                          <PersonAvatar name={acc.account_name} src={acc.profile_picture_url} className="size-5" />
                          <span>{acc.account_name}</span>
                          {acc.is_premium && <Crown className="ml-1 size-3 text-warning" aria-label="Premium" />}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                // Multi-account supported: selectable rows
                <div className="space-y-2">
                  <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg border bg-muted/30 p-2" role="group" aria-labelledby="campaign-sender-label">
                    {loadingAccounts ? (
                      <div className="flex items-center gap-2 p-2 text-sm text-muted-foreground">
                        <Loader2 className="size-4 animate-spin" />
                        Loading accounts...
                      </div>
                    ) : accounts.length === 0 ? (
                      <div className="p-2 text-sm text-muted-foreground">No active LinkedIn accounts found. Add one first.</div>
                    ) : (
                      accounts.map((acc) => {
                        const isSelected = selectedAccountIds.includes(acc.id);
                        const id = `sender-${acc.id}`;
                        return (
                          <label
                            key={acc.id}
                            htmlFor={id}
                            className={cn(
                              "flex min-h-12 cursor-pointer items-center gap-3 rounded-md border bg-background p-2.5 transition-colors focus-within:ring-2 focus-within:ring-ring motion-reduce:transition-none",
                              isSelected ? "border-primary/50 bg-primary/5" : "border-transparent hover:border-border",
                              isSubmitting && "cursor-not-allowed opacity-60",
                            )}
                          >
                            <Checkbox id={id} checked={isSelected} disabled={isSubmitting} onCheckedChange={() => toggleAccount(acc.id)} />
                            <PersonAvatar name={acc.account_name} src={acc.profile_picture_url} className="size-8" />
                            <span className="min-w-0 flex-1 truncate text-sm font-medium">{acc.account_name}</span>
                            {acc.is_premium && (
                              <Tag>
                                <Crown className="size-3 text-warning" aria-hidden /> Premium
                              </Tag>
                            )}
                          </label>
                        );
                      })
                    )}
                  </div>
                  {accounts.length > 1 && (
                    <p className="text-xs text-muted-foreground" role="status">
                      {selectedAccountIds.length} of {accounts.length} accounts selected
                    </p>
                  )}
                </div>
              )}
              {isLockedInbound && <p className="text-xs text-muted-foreground">This lead sheet is tied to the account above, so it cannot be changed here.</p>}
              {!isMultiAccountSupported && selectedLeadSheet && !isLockedInbound && (
                <InlineNotice tone="warning" className="py-1.5 text-xs">
                  This lead sheet type supports only one LinkedIn account.
                </InlineNotice>
              )}
            </section>

            {/* 3. Lead sheet */}
            <section className="grid gap-2">
              <div className="flex items-center gap-2">
                <FormStep n={3} />
                <Label htmlFor="lead-sheet" className="text-sm font-medium">
                  Lead Sheet <span className="font-normal text-muted-foreground">(Optional)</span>
                </Label>
              </div>
              <Select value={selectedLeadSheetId} onValueChange={handleLeadSheetSelect} disabled={isSubmitting || loadingLeadSheets}>
                <SelectTrigger id="lead-sheet" className="h-11 sm:h-9">
                  <SelectValue placeholder={loadingLeadSheets ? "Loading..." : "Select lead sheet (optional)..."} />
                </SelectTrigger>
                <SelectContent>
                  {leadSheets.length === 0 && !loadingLeadSheets ? (
                    <div className="p-2 text-sm text-muted-foreground">No lead sheets available.</div>
                  ) : (
                    leadSheets.map((sheet) => {
                      const t = sheet.type || sheet.source_type;
                      const multi = supportsMultiAccount(t);
                      return (
                        <SelectItem key={sheet.id} value={sheet.id}>
                          <div className="flex items-center justify-between gap-4">
                            <span>{sheet.name}</span>
                            <div className="flex items-center gap-2">
                              <Badge variant="outline" className="text-xs">
                                {sheet.lead_count || 0} leads
                              </Badge>
                              {!multi && (
                                <Badge variant="secondary" className="text-xs">
                                  Single account
                                </Badge>
                              )}
                            </div>
                          </div>
                        </SelectItem>
                      );
                    })
                  )}
                </SelectContent>
              </Select>
              {selectedLeadSheet && sheetType && (
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Tag>{getLeadSheetTypeLabel(sheetType)}</Tag>
                  <span>{(selectedLeadSheet.lead_count || 0).toLocaleString()} leads. This sets which steps the campaign flow offers.</span>
                </p>
              )}
              <div>
                <Button type="button" variant="outline" size="sm" onClick={handleCreateNewLeadSheet} disabled={isSubmitting} className="h-11 sm:h-9">
                  <Plus className="mr-2 size-4" />
                  Create New Lead Sheet
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">You can select a lead sheet now or add one later. Lead sheets contain the leads your campaign will target.</p>
            </section>
          </div>

          <DialogFooter className="shrink-0 flex-row gap-2 border-t bg-muted/30 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-end sm:space-x-0 sm:px-6">
            <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting} className="h-11 flex-1 sm:h-9 sm:flex-none">
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit} className="h-11 flex-1 sm:h-9 sm:flex-none">
              {isSubmitting ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" />
                  Creating...
                </>
              ) : (
                "Create Campaign"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Required() {
  return (
    <>
      <span aria-hidden className="text-danger-fg">*</span>
      <span className="sr-only">(required)</span>
    </>
  );
}

function FormStep({ n }: { n: number }) {
  return (
    <span aria-hidden className="flex size-5 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">
      {n}
    </span>
  );
}
