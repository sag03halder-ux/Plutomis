"use client";

import { PictureOrFallback } from "@/components/ds/PictureOrFallback";
import { useState, useEffect, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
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
import { accountsApi } from "@/lib/api/accounts-api";
import { leadsApi } from "@/lib/api/leads-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useFundingSuite } from "@/hooks/useFundingSuite";
import { toast } from "sonner";
import type { LinkedinAccount } from "@plutomis/shared-types";
import { LeadSheetType } from "@plutomis/shared-constants";
import {
  Check,
  Loader2,
  Search,
  Heart,
  Link as LinkIcon,
  Compass,
  Upload,
  UserCheck,
  Users,
  Send,
  Crown,
  Rss,
  Target,
  Landmark,
} from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting/InlineNotice";
import { initialsFor } from "@/components/campaigns/targeting/targeting-model";
import { cn } from "@/lib/utils";
import { applySuggestion, buildIcpConfig, EMPTY_ICP_FORM, type IcpFormValues } from "@/lib/icpForm";
import IcpSuggest from "@/components/leads/IcpSuggest";
import IcpFormFields from "@/components/leads/IcpFormFields";

// ---------------------------------------------------------------------------
// Lead sheet type definitions
// ---------------------------------------------------------------------------
interface LeadSheetTypeOption {
  id: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  requiresPremium?: boolean;
}

const LEAD_SHEET_TYPES: LeadSheetTypeOption[] = [
  {
    id: "linkedin_search",
    title: "LinkedIn search",
    description: "Search LinkedIn people by keywords and filters, then pick who to import",
    icon: Search,
  },
  {
    id: "post_engagers",
    title: "Post engagers",
    description: "Target people who engaged with a LinkedIn post",
    icon: Heart,
  },
  {
    id: "feed_automation",
    title: "Feed Automation",
    description: "Watch your LinkedIn feed for keywords and interactions",
    icon: Rss,
  },
  {
    id: "sales_navigator",
    title: "Sales Navigator",
    description: "Advanced filters from a Sales Navigator account",
    icon: Compass,
    requiresPremium: true,
  },
  {
    id: "linkedin_url_search",
    title: "LinkedIn URL search",
    description: "Paste a LinkedIn or Sales Navigator search address and import the results",
    icon: LinkIcon,
  },
  {
    id: "vc_funds",
    title: "VC funds",
    description: "Pick investors from a curated directory of funds. You choose the funds on the next page, their decision makers become the list",
    icon: Landmark,
  },
  {
    id: "custom_list",
    title: "Custom list",
    description: "Upload a CSV file of people",
    icon: Upload,
  },
  {
    id: "incoming_invitations",
    title: "Incoming Invitations",
    description: "Sync the connection invitations you have received (updates every 6 hours)",
    icon: UserCheck,
  },
  {
    id: "sent_connection_requests",
    title: "Sent Connection Requests",
    description: "Sync your pending sent connection requests",
    icon: Send,
  },
  {
    id: "existing_connections",
    title: "Existing Connections",
    description: "Import everyone you are already connected to",
    icon: Users,
  },
  {
    id: "icp_daily",
    title: "Daily ICP leads",
    description: "Fills itself with new decision makers every day, from companies hiring for what you sell",
    icon: Target,
  },
];

/** How the type step groups the cards. Presentation only: every type keeps its own id and payload. */
const TYPE_GROUPS: Array<{ id: string; title: string; ids: string[] }> = [
  { id: "find", title: "Find people on LinkedIn", ids: ["linkedin_search", "sales_navigator", "linkedin_url_search", "post_engagers", "vc_funds"] },
  { id: "sync", title: "Sync from your account", ids: ["incoming_invitations", "sent_connection_requests", "existing_connections"] },
  { id: "other", title: "Bring in or automate", ids: ["custom_list", "feed_automation", "icp_daily"] },
];

// ---------------------------------------------------------------------------
// Component props
// ---------------------------------------------------------------------------
interface CreateLeadSheetModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialType?: string | null;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export default function CreateLeadSheetModal({
  open,
  onOpenChange,
  initialType,
}: CreateLeadSheetModalProps) {
  const navigate = useNavigate();
  const { workspaceId } = useWorkspace();
  // the VC fund directory is part of the Funding suite: without it there is no "VC funds" source
  const { enabled: fundingSuite } = useFundingSuite();

  // Form state
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState("");
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [selectedType, setSelectedType] = useState<LeadSheetTypeOption | null>(null);
  const [icpForm, setIcpForm] = useState<IcpFormValues>(EMPTY_ICP_FORM);
  // the Daily ICP leads type is only offered where the feature is switched on
  const [dailyLeadsOn, setDailyLeadsOn] = useState(false);

  // Async state
  const [accounts, setAccounts] = useState<LinkedinAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  // ---------------------------------------------------------------------------
  // Load LinkedIn accounts
  // ---------------------------------------------------------------------------
  const loadAccounts = useCallback(async () => {
    if (!workspaceId) return;
    setLoadingAccounts(true);
    const { data, error } = await accountsApi.listLinkedInAccounts({
      workspace_id: workspaceId,
    });
    if (error || !data) {
      setAccounts([]);
    } else {
      // Filter to active accounts only
      setAccounts(
        (data as any[]).filter(
          (acc: any) =>
            acc.status === "active" && acc.workspace_id === workspaceId
        )
      );
    }
    setLoadingAccounts(false);
  }, [workspaceId]);

  // ---------------------------------------------------------------------------
  // Reset state on open/close + handle initial type from URL
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!open) {
      setStep(1);
      setName("");
      setSelectedAccountId("");
      setSelectedType(null);
      setIcpForm(EMPTY_ICP_FORM);
      setIsCreating(false);
      return;
    }

    // Pre-load accounts ONLY when modal opens (not on every accounts change)
    loadAccounts();
    if (workspaceId) {
      leadsApi.dailyLeadsStatus(workspaceId).then(({ data }) => setDailyLeadsOn(!!data?.enabled));
    }

    // Handle initial type from URL param (e.g. ?type=sales_navigator)
    if (initialType) {
      const found = LEAD_SHEET_TYPES.find((t) => t.id === initialType);
      if (found) {
        setSelectedType(found);
        setStep(2);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialType]);

  // Auto-select single account when accounts list settles
  useEffect(() => {
    if (open && accounts.length === 1 && !selectedAccountId) {
      setSelectedAccountId((accounts[0] as any).id);
    }
  }, [open, accounts, selectedAccountId]);

  // ---------------------------------------------------------------------------
  // Find selected account object (using snake_case fields from API)
  // ---------------------------------------------------------------------------
  const selectedAccount: any = accounts.find(
    (acc: any) => acc.id === selectedAccountId
  );

  // ---------------------------------------------------------------------------
  // Premium check for Sales Navigator
  // ---------------------------------------------------------------------------
  const handleTypeSelect = (type: LeadSheetTypeOption) => {
    // the VC fund directory is its own page: the list is built there from the funds you pick
    if (type.id === "vc_funds") {
      onOpenChange(false);
      navigate("/funds");
      return;
    }
    if (type.requiresPremium && selectedAccount && !selectedAccount.is_premium) {
      toast.error("Premium Account Required", {
        description:
          "Sales Navigator features require a LinkedIn Premium account. Please select a Premium account or choose a different lead sheet type.",
      });
      return;
    }
    setSelectedType(type);
  };

  // ---------------------------------------------------------------------------
  // Create lead sheet
  // ---------------------------------------------------------------------------
  const handleCreate = async () => {
    if (!name.trim() || !selectedType || !selectedAccountId || !workspaceId) return;

    let icpConfig: object | undefined;
    if (selectedType.id === "icp_daily") {
      const built = buildIcpConfig(icpForm);
      if ("error" in built) {
        toast.error(built.error);
        return;
      }
      icpConfig = built.config;
    }

    setIsCreating(true);
    const { data, error } = await leadsApi.createLeadSheet({
      name: name.trim(),
      linkedin_account_id: selectedAccountId,
      linkedin_account_ids: [selectedAccountId],
      source_type: selectedType.id,
      type: selectedType.id as LeadSheetType,
      source_post_id: null,
      lead_count: 0,
      import_status: "idle",
      workspace_id: workspaceId,
      ...(icpConfig ? { icp_config: icpConfig } : {}),
    } as any);

    if (error) {
      toast.error("Failed to create lead sheet", {
        description: error.message,
      });
      setIsCreating(false);
      return;
    }

    if (data) {
      toast.success("Lead sheet created");
      onOpenChange(false);
      // Navigate to the new lead sheet's detail page
      const sheetId = data.id || (data as any).$id;
      if (sheetId) {
        navigate(`/lists/${sheetId}`);
      }
    }
    setIsCreating(false);
  };

  // ---------------------------------------------------------------------------
  // Step 1: name + account
  // ---------------------------------------------------------------------------
  const renderStep1 = () => (
    <div className="space-y-6">
      {/* Lead Sheet Name */}
      <div className="space-y-2">
        <Label htmlFor="ls-name" className="text-sm font-medium">
          Lead sheet name
        </Label>
        <Input
          id="ls-name"
          value={name}
          onChange={(e) => setName(e.target.value.slice(0, 50))}
          placeholder="e.g. Tech Startup Founders Q1 2024"
          className="h-10 max-sm:h-11"
          maxLength={50}
          autoFocus
        />
        <div className="text-right text-xs tabular-nums text-muted-foreground">
          {name.length}/50
        </div>
      </div>

      {/* LinkedIn Account Selection */}
      <div className="space-y-2">
        <Label htmlFor="ls-account" className="text-sm font-medium">
          LinkedIn Account
        </Label>
        {loadingAccounts ? (
          <div className="flex h-10 items-center gap-2 rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground max-sm:h-11" role="status">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
            Loading accounts...
          </div>
        ) : (
          <Select
            value={selectedAccountId}
            onValueChange={setSelectedAccountId}
          >
            <SelectTrigger id="ls-account" className="h-10 max-sm:h-11">
              <SelectValue placeholder="Select an account..." />
            </SelectTrigger>
            <SelectContent>
              {accounts.length === 0 ? (
                <div className="p-2 text-sm text-muted-foreground">
                  No active LinkedIn accounts found. Add one first.
                </div>
              ) : (
                (accounts as any[]).map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    <div className="flex items-center gap-2">
                      <PictureOrFallback
                        src={account.profile_picture_url}
                        className="size-5 rounded-full object-cover"
                        fallback={
                          <span aria-hidden className="flex size-5 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground">
                            {initialsFor(account.account_name)}
                          </span>
                        }
                      />
                      <span>{account.account_name}</span>
                      {account.is_premium && (
                        <Crown aria-label="Premium account" className="ml-1 size-3 text-warning" />
                      )}
                    </div>
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
        )}
        {!loadingAccounts && accounts.length === 0 && (
          <InlineNotice tone="warning" title="No LinkedIn account is connected">
            Go to{" "}
            <Link to="/accounts" className="font-medium underline underline-offset-2">
              Accounts
            </Link>{" "}
            to connect a LinkedIn account first.
          </InlineNotice>
        )}
      </div>
    </div>
  );

  // ---------------------------------------------------------------------------
  // Step 2: type selection
  // ---------------------------------------------------------------------------
  const renderStep2 = () => (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">Choose how you want to collect leads</p>

      <div role="radiogroup" aria-label="Lead sheet type" className="space-y-5">
        {TYPE_GROUPS.map((group) => {
          const types = group.ids
            .map((id) => LEAD_SHEET_TYPES.find((t) => t.id === id)!)
            .filter((type) => type.id !== "icp_daily" || dailyLeadsOn)
            .filter((type) => type.id !== "vc_funds" || fundingSuite);
          return (
            <div key={group.id} role="group" aria-labelledby={`ls-group-${group.id}`} className="space-y-2">
              <h3 id={`ls-group-${group.id}`} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.title}
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {types.map((type) => {
                  const Icon = type.icon;
                  const isPremiumRequired = !!(type.requiresPremium && selectedAccount && !selectedAccount.is_premium);
                  const isSelected = selectedType?.id === type.id;
                  return (
                    <button
                      key={type.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      disabled={isPremiumRequired}
                      onClick={() => handleTypeSelect(type)}
                      className={cn(
                        "relative flex min-h-[4.5rem] items-start gap-3 rounded-xl border bg-card p-3.5 text-left transition-colors motion-reduce:transition-none",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isPremiumRequired
                          ? "cursor-not-allowed opacity-60"
                          : isSelected
                            ? "border-primary bg-primary/5 ring-1 ring-primary"
                            : "hover:border-foreground/25 hover:bg-accent/50",
                      )}
                    >
                      <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", isSelected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                        <Icon className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1 pr-5">
                        <span className="flex items-center gap-1.5 text-sm font-medium">
                          {type.title}
                          {type.requiresPremium && <Crown aria-hidden className="size-3 text-warning" />}
                        </span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{type.description}</span>
                        {isPremiumRequired && (
                          <span className="mt-1.5 inline-flex rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-medium text-warning-fg">
                            Premium Required
                          </span>
                        )}
                      </span>
                      {isSelected && (
                        <span aria-hidden className="absolute right-3 top-3 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                          <Check className="size-3" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  // ---------------------------------------------------------------------------
  // Step 3 (Daily ICP leads only): who to find
  // ---------------------------------------------------------------------------
  const setIcp = (patch: Partial<IcpFormValues>) => setIcpForm((prev) => ({ ...prev, ...patch }));
  const renderStep3 = () => (
    <div className="space-y-4">
      <IcpSuggest workspaceId={workspaceId} onSuggestion={(suggestion) => setIcpForm((prev) => applySuggestion(prev, suggestion))} />
      <IcpFormFields values={icpForm} onChange={setIcp} workspaceId={workspaceId ?? undefined} />

      <p className="text-xs text-muted-foreground">
        New people are added to this sheet every day, automatically. Add the sheet to a campaign and start it, and each day's new people are contacted automatically inside the campaign's limits. Until then nobody is contacted.
      </p>
    </div>
  );

  const creating = (
    <>
      <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
      Creating...
    </>
  );

  const renderFooter = () =>
    step === 1 ? (
      <>
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isCreating} className="max-sm:h-11">
          Cancel
        </Button>
        <Button onClick={() => setStep(2)} disabled={!name.trim() || !selectedAccountId} className="max-sm:h-11">
          Next
        </Button>
      </>
    ) : step === 2 ? (
      <>
        <Button variant="outline" onClick={() => setStep(1)} disabled={isCreating} className="max-sm:h-11">
          Back
        </Button>
        {selectedType?.id === "icp_daily" ? (
          <Button onClick={() => setStep(3)} disabled={isCreating} className="max-sm:h-11">
            Next
          </Button>
        ) : (
          <Button onClick={handleCreate} disabled={!selectedType || isCreating} className="max-sm:h-11">
            {isCreating ? creating : "Create lead sheet"}
          </Button>
        )}
      </>
    ) : (
      <>
        <Button variant="outline" onClick={() => setStep(2)} disabled={isCreating} className="max-sm:h-11">Back</Button>
        <Button onClick={handleCreate} disabled={isCreating} className="max-sm:h-11">
          {isCreating ? creating : "Create lead sheet"}
        </Button>
      </>
    );

  const stepLabels = selectedType?.id === "icp_daily" ? ["Details", "Type", "Ideal customer"] : ["Details", "Type"];

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex max-h-[90vh] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-2xl",
          "max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none",
        )}
      >
        <DialogHeader className="shrink-0 space-y-3 border-b p-5 pr-12 text-left sm:px-6">
          <div>
            <DialogTitle>
              {step === 1
                ? "Create a new lead sheet"
                : step === 2
                  ? "Choose lead sheet type"
                  : "Describe your ideal customer"}
            </DialogTitle>
            <DialogDescription className="mt-1">
              {step === 1
                ? "Configure your lead sheet details"
                : step === 2
                  ? `${name.trim() || "Your lead sheet"} will use ${selectedAccount?.account_name ?? "the account you picked"}.`
                  : "Tell us who to find. You can change this later."}
            </DialogDescription>
          </div>
          {/* Step indicator */}
          <ol className="flex items-center gap-2 text-xs" aria-label="Steps">
            {stepLabels.map((label, i) => {
              const n = i + 1;
              return (
                <li key={label} aria-current={n === step ? "step" : undefined} className="flex items-center gap-2">
                  <span
                    className={cn(
                      "flex size-5 items-center justify-center rounded-full border text-[11px] font-semibold tabular-nums",
                      n < step && "border-primary bg-primary text-primary-foreground",
                      n === step && "border-primary text-primary",
                      n > step && "text-muted-foreground",
                    )}
                  >
                    {n < step ? <Check aria-hidden className="size-3" /> : n}
                  </span>
                  <span className={cn(n === step ? "font-medium text-foreground" : "text-muted-foreground")}>{label}</span>
                  {i < stepLabels.length - 1 && <span aria-hidden className="h-px w-5 bg-border" />}
                </li>
              );
            })}
          </ol>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
          {step === 1 ? renderStep1() : step === 2 ? renderStep2() : renderStep3()}
        </div>

        <DialogFooter className="shrink-0 flex-row justify-end gap-2 border-t bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:space-x-0 sm:px-6 [&>button]:flex-1 sm:[&>button]:flex-none">
          {renderFooter()}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
