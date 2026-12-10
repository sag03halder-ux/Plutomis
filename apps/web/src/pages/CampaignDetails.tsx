"use client";

import { lazy, Suspense, useState, useMemo, useEffect, useCallback, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CAMPAIGN_FIELD_TAB, ShowMeBanner } from "@/components/copilot/ShowMeBanner";
import { Button } from "@/components/ui/button";
import { PageLoader } from "@/components/PageLoader";
import { PageContainer } from "@/components/ds/PageContainer";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { followUpStepProblem, workingHoursProblem } from "@/lib/campaign-validation";
import { Alert, AlertDescription } from "@/components/ui/alert";

import {
  CampaignHeader,
  LeadSheetSelector,
  type Campaign,
  type CampaignAccount,
} from "@/components/campaigns/CampaignHeader";
import CampaignDashboard from "@/components/campaigns/CampaignDashboard";
import { CampaignFunnelSummary } from "@/components/campaigns/CampaignFunnelSummary";
import { StuckLeadsPanel } from "@/components/campaigns/StuckLeadsPanel";
import { FollowUpReviewBar } from "@/components/campaigns/FollowUpReviewDialog";
import { CampaignSetupChecklist } from "@/components/campaigns/CampaignSetupChecklist";
import { UnsavedChangesBar, SetupStepBar } from "@/components/campaigns/UnsavedChangesBar";
import { LinkedTasks } from "@/components/tasks/LinkedTasks";
import AudienceTab from "@/components/campaigns/AudienceTab";
import LeadDetailsDrawer from "@/components/leads/LeadDetailsDrawer";
import CampaignFlowTab from "@/components/campaigns/CampaignFlowTab";
// The Bot tab replaces AI Conversation; the old controls live inside it (legacy section).
const CampaignBotTab = lazy(() => import("@/components/campaigns/CampaignBotTab"));
import ScheduleTab from "@/components/campaigns/ScheduleTab";
const FunnelTab = lazy(() => import("@/components/funnel/FunnelTab"));
import TargetingTab from "@/components/campaigns/TargetingTab";
import SalesNavTargetingTab from "@/components/campaigns/SalesNavTargetingTab";
import UrlTargetingTab from "@/components/campaigns/UrlTargetingTab";
import PostEngagersTargetingTab from "@/components/campaigns/PostEngagersTargetingTab";
import PreviewTab from "@/components/campaigns/PreviewTab";
import { RecordComments } from "@/components/messages/RecordComments";

import { campaignsApi } from "@/lib/api/campaigns-api";
import { campaignOverviewApi, campaignOverviewKeys } from "@/lib/api/campaign-overview-api";
import { buildSetupChecklist, campaignUsesDeckLink, startBlockers, type SetupTab } from "@/lib/campaign-setup";
import { DECK_MISSING_MESSAGE, RAISE_PROFILE_PATH } from "@/lib/template-variables";
import { changedFields, snapshot, type DirtySnapshot } from "@/lib/campaign-dirty";
import { leadsApi } from "@/lib/api/leads-api";
import DailyIcpPanel from "@/components/leads/DailyIcpPanel";
import { accountsApi } from "@/lib/api/accounts-api";
import { keepKnownAccountIds } from "@/lib/campaign-accounts";
import { isDeadReference } from "@/lib/dead-reference";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useHasDeck } from "@/components/raise/deck-hooks";
import type { LeadSheet, Lead } from "@plutomis/shared-types";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function detectLeadSheetType(sheet?: { type?: string; source_type?: string } | null) {
  if (!sheet) return "linkedin_search";
  return (sheet as any).type || (sheet as any).source_type || "linkedin_search";
}

/** The fields the page-level save persists, for the unsaved-changes bar. */
function snapshotOf(c: any, accountIds: string[]): DirtySnapshot {
  return snapshot({
    name: c?.name,
    accountIds,
    leadSheetId: c?.lead_sheet_id,
    scheduleTimezone: c?.schedule_timezone,
    workingHours: c?.working_hours,
  });
}

/** Account ids of a campaign row, whatever shape the API sent them in. */
function accountIdsOf(c: any): string[] {
  const raw: unknown = c?.linkedin_account_ids;
  let ids: string[] = [];
  if (Array.isArray(raw)) ids = raw;
  else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) ids = parsed;
    } catch {
      ids = [];
    }
  }
  return ids.length > 0 ? ids : c?.linkedin_account_id ? [c.linkedin_account_id] : [];
}

// ─── Main Page ──────────────────────────────────────────────────────────────

/** What the page keeps of its lead sheet. A Daily ICP leads sheet also carries its ICP and its last run, which the Targeting tab shows. */
function toLeadSheetState(data: any) {
  return {
    id: data.id,
    name: data.name,
    lead_count: data.lead_count ?? data.config?.lead_count ?? 0,
    type: data.type || "linkedin_search",
    ...(data.icp_config !== undefined ? { icp_config: data.icp_config, icp_last_run_at: data.icp_last_run_at ?? null, icp_last_run_stats: data.icp_last_run_stats ?? null } : {}),
  };
}

export default function CampaignDetailsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { workspaceId } = useWorkspace();
  // Parse ?id=campaignId/tabName/page
  const rawId = searchParams.get("id");
  const [campaignId, rawUrlTab] = (rawId || "").split("/");
  // Links to the old AI Conversation tab land on the Bot tab.
  const initialUrlTab = rawUrlTab === "ai-conversation" ? "bot" : rawUrlTab;

  const [isLoading, setIsLoading] = useState(true);
  const [campaign, setCampaign] = useState<any>(null);
  const [allAccounts, setAllAccounts] = useState<CampaignAccount[]>([]);
  // true once the account list came back, so an account id with no account behind it can be told from "still loading"
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [leadSheets, setLeadSheets] = useState<any[]>([]);
  // true once the lead sheet list came back, so a sheet id with no sheet behind it can be told from "still loading"
  const [sheetsLoaded, setSheetsLoaded] = useState(false);
  const [leadSheet, setLeadSheet] = useState<any>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [leadsTotal, setLeadsTotal] = useState(0);
  const [flowSteps, setFlowSteps] = useState<any[]>([]);
  const [currentTab, setCurrentTab] = useState(initialUrlTab || null);
  // The audience list loads LEADS_PAGE_SIZE at a time as the user scrolls.
  const [leadsPerPage] = useState(50);
  const [leadsSortBy, setLeadsSortBy] = useState("progression");
  const [leadsStatusFilter, setLeadsStatusFilter] = useState("all");
  const [leadsSearch, setLeadsSearch] = useState("");
  const [leadsStatusCounts, setLeadsStatusCounts] = useState<Record<string, number>>({});
  const [leadsLoading, setLeadsLoading] = useState(false);
  const [leadsError, setLeadsError] = useState<string | null>(null);
  const [openLead, setOpenLead] = useState<Lead | null>(null);
  // Only the newest request may write results: a slow response for an old filter must not overwrite a newer one.
  const leadsRequestRef = useRef(0);
  // Loaded-so-far count and the one in-flight "load more", so a scroll cannot ask for the same rows twice.
  const leadsCountRef = useRef(0);
  const leadsAppendingRef = useRef(false);
  const leadsRetryAppendRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  // A draft campaign with no lead sheet gets one the moment its Targeting tab is used (see the effect below).
  // The Targeting tab stays visible for the rest of this visit even though the campaign now has a sheet.
  const [targetingPinned, setTargetingPinned] = useState(false);
  const ensuringSheetRef = useRef(false);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const [isStarting, setIsStarting] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  // What the page-level save would persist, as it was when the campaign loaded or was last saved (see lib/campaign-dirty).
  const [baseline, setBaseline] = useState<DirtySnapshot | null>(null);
  // The Schedule tab seeds its displayed hours and time zone into the campaign when it opens. That is not an edit by the person,
  // so changes made in the first moment after it mounts are folded into the baseline.
  const scheduleSeedUntil = useRef(0);
  const rebaseScheduleRef = useRef(false);

  // Today's sends and the reasons this campaign is not sending (shared with the Campaigns list).
  const overviewQuery = useQuery({
    queryKey: campaignOverviewKeys.all(workspaceId),
    queryFn: ({ signal }) => campaignOverviewApi.list(signal),
    enabled: !!workspaceId,
    staleTime: 30_000,
  });
  const overviewRow = overviewQuery.data?.find((r) => r.id === campaignId);

  // Load campaign
  useEffect(() => {
    if (!campaignId || !workspaceId) return;
    setIsLoading(true);
    campaignsApi.get(campaignId, workspaceId).then(({ data, error }) => {
      if (error || !data) {
        toast.error("Failed to load campaign", { description: error?.message });
        setCampaign(null);
        setIsLoading(false);
        return;
      }
      const c = data as unknown as Campaign;
      setCampaign(c);
      // Older API responses sent this as a JSON string; spreading a string later in
      // handleAccountChange turned it into a list of single characters.
      const rawAccountIds: unknown = c.linkedin_account_ids;
      let accountIds: string[] = [];
      if (Array.isArray(rawAccountIds)) {
        accountIds = rawAccountIds;
      } else if (typeof rawAccountIds === "string") {
        try {
          const parsed = JSON.parse(rawAccountIds);
          if (Array.isArray(parsed)) accountIds = parsed;
        } catch {
          accountIds = [];
        }
      }
      const finalAccountIds =
        accountIds.length > 0
          ? accountIds
          : c.linkedin_account_id
            ? [c.linkedin_account_id]
            : [];
      setSelectedAccountIds(finalAccountIds);
      setBaseline(snapshotOf(c, finalAccountIds));

      // opened by Xupy ("show me"): land on the tab that holds what it changed
      const changedTab = (searchParams.get("changed") ?? "").split(",").map((f) => CAMPAIGN_FIELD_TAB[f]).find(Boolean);
      if (!initialUrlTab && changedTab) {
        setCurrentTab(changedTab);
      } else if (!initialUrlTab) {
        if (c.status === "draft") {
          setCurrentTab(c.lead_sheet_id ? "audience" : "targeting");
        } else {
          setCurrentTab("overview");
        }
      }
      setIsLoading(false);
    });
  }, [campaignId, workspaceId]);

  // Load LinkedIn accounts
  useEffect(() => {
    if (!workspaceId) return;
    accountsApi.listLinkedInAccounts({ workspace_id: workspaceId }).then(({ data }) => {
      if (data) {
        setAccountsLoaded(true);
        setAllAccounts(
          data.map((acc: any) => ({
            id: acc.id,
            account_id: acc.account_id,
            account_name: acc.account_name || acc.name || acc.email || "LinkedIn Account",
            profile_picture_url: acc.profile_picture_url || acc.avatarUrl,
            is_premium: Boolean(acc.is_premium),
            linkedin_account_type: acc.linkedin_account_type,
            status: acc.status,
            connections_count: acc.connections_count,
            location: acc.location,
            last_activity: acc.last_activity,
            workspace_name: acc.workspace_name,
            weekly_connection_limit: acc.weekly_connection_limit,
            weekly_message_limit: acc.weekly_message_limit,
            weekly_inmail_limit: acc.weekly_inmail_limit,
            inmail_balance: acc.inmail_balance,
            last_inmail_check: acc.last_inmail_check,
          })),
        );
      }
    });
  }, [workspaceId]);

  // Load lead sheets
  useEffect(() => {
    if (!workspaceId) return;
    leadsApi.listLeadSheets(workspaceId).then(({ data }) => {
      if (data) {
        setSheetsLoaded(true);
        setLeadSheets(
          data.map((s: LeadSheet) => ({
            id: s.id,
            name: s.name,
            // the API returns lead_count at the top level (there is no `config.lead_count`, so this always read 0)
            lead_count: (s as any).lead_count ?? (s as any).config?.lead_count ?? 0,
            type: (s as any).type || "linkedin_search",
          })),
        );
      }
    });
  }, [workspaceId]);

  // Load leads for the audience tab. `append` fetches the next batch after what is already on
  // screen (infinite scroll); otherwise the list restarts from the top.
  const loadLeads = useCallback((append = false) => {
    if (!workspaceId) return;
    // Prefer lead_sheet_id (matches agency-site behavior) — fall back to
    // campaignId for legacy campaigns that don't have a lead sheet yet.
    // IMPORTANT: leads imported via auto-import-leads have leads.campaign_id =
    // NULL even when the campaign is bound to the lead sheet. Filtering by
    // BOTH lead_sheet_id AND campaign_id would yield zero rows. Use ONE OR
    // THE OTHER, not both.
    // Wait for the campaign: before it arrives there is no lead sheet yet, so this asked for the leads of the campaign id
    // (an empty, wasted request) and then again with the sheet.
    if (!campaign) return;
    const leadSheetId = campaign?.lead_sheet_id;
    const scopeBySheet = !!leadSheetId;
    if (!leadSheetId && !campaignId) return;
    if (append && leadsAppendingRef.current) return;
    const requestId = ++leadsRequestRef.current;
    leadsAppendingRef.current = append;
    leadsRetryAppendRef.current = append;
    setLeadsLoading(true);
    setLeadsError(null);
    leadsApi
      .listPage({
        workspaceId,
        ...(scopeBySheet ? { leadSheetId } : { campaignId }),
        status: leadsStatusFilter,
        search: leadsSearch,
        limit: leadsPerPage,
        offset: append ? leadsCountRef.current : 0,
        orderBy: leadsSortBy,
        includeCounts: !append,
      })
      .then(({ data, error }) => {
        if (requestId !== leadsRequestRef.current) return; // a newer request superseded this one
        leadsAppendingRef.current = false;
        setLeadsLoading(false);
        if (error || !data) {
          // Keep what is on screen and say so; showing "No leads imported yet" for a failed
          // request told customers their audience was empty.
          setLeadsError(error?.message || "Could not load leads");
          return;
        }
        setLeads((prev) => {
          let next = data.leads as Lead[];
          if (append) {
            // New leads arriving mid-scroll shift the offsets: never show a lead twice.
            const seen = new Set(prev.map((l) => l.id));
            next = [...prev, ...next.filter((l) => !seen.has(l.id))];
          }
          leadsCountRef.current = next.length;
          return next;
        });
        setLeadsTotal(data.total);
        if (!append) setLeadsStatusCounts(data.statusCounts);
      });
  // `campaign` itself changes on every edit in other tabs; only whether it has loaded and which sheet it uses matter here.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId, !!campaign, campaign?.lead_sheet_id, workspaceId, leadsPerPage, leadsSortBy, leadsStatusFilter, leadsSearch]);

  useEffect(() => {
    if (currentTab === "audience") {
      loadLeads();
    }
  }, [currentTab, loadLeads]);

  // Load lead sheet for source type detection
  useEffect(() => {
    if (!campaign?.lead_sheet_id || !workspaceId) return;
    leadsApi.getLeadSheet(campaign.lead_sheet_id, workspaceId).then(({ data }) => {
      if (data) {
        setLeadSheet(toLeadSheetState(data));
      }
    });
  }, [campaign?.lead_sheet_id, workspaceId]);

  const selectedAccounts = useMemo(() => {
    if (!selectedAccountIds.length) return [];
    return allAccounts.filter((acc) => selectedAccountIds.includes(acc.id));
  }, [selectedAccountIds, allAccounts]);

  // The Follow-up step is on but no message is written: nobody is messaged after accepting.
  const followUpProblem = useMemo(() => {
    if (!campaign) return null;
    const liveStep = flowSteps.find((s: any) => s?.id === "follow_up");
    return followUpStepProblem(
      liveStep ? flowSteps : campaign.flow_settings,
      campaign.followUpMessages ?? campaign.follow_up_messages,
    );
  }, [campaign, flowSteps]);

  const effectiveCampaignType = useMemo(() => {
    if (!campaign) return "linkedin_search";
    const sheetType = detectLeadSheetType(leadSheet);
    return campaign.source_type || sheetType;
  }, [campaign, leadSheet]);

  // Unsaved changes: what differs from the baseline in the fields the page-level save writes.
  const currentSnapshot = useMemo(() => (campaign ? snapshotOf(campaign, selectedAccountIds) : null), [campaign, selectedAccountIds]);
  const changes = useMemo(() => (currentSnapshot ? changedFields(baseline, currentSnapshot) : []), [baseline, currentSnapshot]);
  // Pitch deck link: asked of the server only when a message of this campaign uses it
  const deckLinkUsed = campaignUsesDeckLink(campaign);
  const hasDeck = useHasDeck(deckLinkUsed);
  const isDirty = changes.length > 0;

  // Defaults the Schedule tab seeds right after it opens are folded into the baseline (only its own two fields). The flag stays up
  // until the seeded values have actually arrived (a render can happen between the flag and the new campaign) or the window is over.
  useEffect(() => {
    if (!rebaseScheduleRef.current || !currentSnapshot || !baseline) return;
    if (Date.now() > scheduleSeedUntil.current) {
      rebaseScheduleRef.current = false;
      return;
    }
    if (currentSnapshot.hours === baseline.hours && currentSnapshot.timezone === baseline.timezone) return;
    rebaseScheduleRef.current = false;
    setBaseline({ ...baseline, hours: currentSnapshot.hours, timezone: currentSnapshot.timezone });
  }, [currentSnapshot, baseline]);
  const scheduleSetCampaign = useCallback((update: any) => {
    setCampaign(update);
    if (Date.now() < scheduleSeedUntil.current) rebaseScheduleRef.current = true;
  }, []);

  // Closing or reloading the tab with unsaved changes asks first.
  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  // The import services all work on a lead sheet (they de-duplicate by it); a campaign without one made
  // every import fail with "Lead sheet not found", the LinkedIn Search tab render with no props at all, and
  // its buttons stay disabled. So create the sheet as soon as the Targeting tab has an account to use, link
  // it to the campaign, and let the targeting tabs run exactly as they do on the Lead Sheet page.
  useEffect(() => {
    if (
      currentTab !== "targeting" ||
      !campaign ||
      campaign.status !== "draft" ||
      campaign.lead_sheet_id ||
      !workspaceId ||
      !campaignId ||
      ensuringSheetRef.current
    )
      return;
    const accountId = selectedAccountIds[0];
    if (!accountId) return;
    ensuringSheetRef.current = true;
    const type = effectiveCampaignType;
    (async () => {
      const { data: sheet, error } = await leadsApi.createLeadSheet({
        name: `${campaign.name || "Campaign"} – leads`,
        linkedin_account_id: accountId,
        linkedin_account_ids: [accountId],
        source_type: type,
        type,
        source_post_id: null,
        lead_count: 0,
        import_status: "idle",
        workspace_id: workspaceId,
      } as any);
      const sheetId = (sheet as any)?.id || (sheet as any)?.$id;
      if (error || !sheetId) {
        ensuringSheetRef.current = false;
        toast.error("Couldn't prepare this campaign's audience", { description: error?.message });
        return;
      }
      const { error: linkError } = await campaignsApi.update(campaignId, {
        workspace_id: workspaceId,
        leadSheetId: sheetId,
        sourceType: type,
        leadSheetType: type,
      } as any);
      if (linkError) {
        ensuringSheetRef.current = false;
        toast.error("Couldn't link the audience to this campaign", { description: linkError.message });
        return;
      }
      setTargetingPinned(true);
      setCampaign((c: any) => (c ? { ...c, lead_sheet_id: sheetId, source_type: type, lead_sheet_type: type } : c));
      setLeadSheets((prev) => [...prev, { id: sheetId, name: (sheet as any)?.name, lead_count: 0, type }]);
      setLeadSheet({ id: sheetId, name: (sheet as any)?.name, lead_count: 0, type });
    })();
  }, [currentTab, campaign, workspaceId, campaignId, selectedAccountIds, effectiveCampaignType]);

  // Sync URL when currentTab changes.
  // NOTE: Do NOT put location.search in the dep array — doing so creates a circular
  // dependency: navigation fires → location.search changes → effect fires again →
  // navigate() is called even when the user is leaving the page → they get pulled back.
  // We read window.location.search inside the effect body for the stale-check instead.
  useEffect(() => {
    if (campaignId && currentTab) {
      const newUrlId = `${campaignId}/${currentTab}`;
      const currentParams = new URLSearchParams(window.location.search);
      const currentIdParam = currentParams.get("id");
      if (currentIdParam !== newUrlId) {
        // keep Xupy's "show me" highlight (?changed=...) until the person dismisses it
        const changed = currentParams.get("changed");
        navigate(`/campaigndetails?id=${newUrlId}${changed ? `&changed=${encodeURIComponent(changed)}` : ""}`, { replace: true });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTab, campaignId, navigate]);

  // Changing how the list is sorted / filtered restarts it from the top (loadLeads re-runs on its own).
  const handleLeadsSortChange = (sort: string) => setLeadsSortBy(sort);
  const handleLeadsStatusFilterChange = (status: string) => setLeadsStatusFilter(status);
  const handleLeadsSearchChange = (search: string) => setLeadsSearch(search);

  const handleAccountChange = (accountId: string) => {
    let newAccountIds: string[];
    if (selectedAccountIds.includes(accountId)) {
      newAccountIds = selectedAccountIds.filter((id) => id !== accountId);
    } else {
      newAccountIds = [...selectedAccountIds, accountId];
    }
    setSelectedAccountIds(newAccountIds);
    setCampaign((c: Record<string, any>) =>
      c
        ? {
            ...c,
            linkedin_account_ids: newAccountIds.length > 0 ? newAccountIds : undefined,
            linkedin_account_id: newAccountIds[0] || undefined,
          }
        : c,
    );
  };

  // The targeting tabs list accounts by their Unipile id, but a campaign stores the internal account id.
  // Saving the raw value made the account unrecognisable after a reload.
  const handleTargetingAccountChange = (accountId: string) => {
    const match = allAccounts.find((a) => a.id === accountId || (a as any).account_id === accountId);
    const internalId = match?.id ?? accountId;
    setSelectedAccountIds([internalId]);
    setCampaign((c: Record<string, any>) =>
      c ? { ...c, linkedin_account_ids: [internalId], linkedin_account_id: internalId } : c,
    );
  };

  const handleDeleteCampaign = async () => {
    if (!campaign || !campaignId || !workspaceId) return;
    setIsSaving(true);
    const { error } = await campaignsApi.deleteCascade(campaignId, workspaceId);
    setIsSaving(false);
    if (error) {
      toast.error("Failed to delete campaign", { description: error.message });
    } else {
      toast.success("Campaign deleted");
      navigate("/campaigns");
    }
  };

  const handleLeadSheetChange = async (newLeadSheetId: string | null) => {
    if (!campaign) return;
    setCampaign({
      ...campaign,
      lead_sheet_id: newLeadSheetId || undefined,
      source_type: newLeadSheetId
        ? leadSheets.find((s) => s.id === newLeadSheetId)?.type || "linkedin_search"
        : campaign.source_type,
    });
    if (newLeadSheetId) {
      setLeadSheet(leadSheets.find((s) => s.id === newLeadSheetId));
    } else {
      setLeadSheet(null);
    }
  };

  // Everything the setup tabs can change. The accounts and lead sheet were left out, so picking another
  // account or sheet only changed the screen: the crons kept using the old ones (and an account the user
  // removed kept sending).
  // Only accounts that still exist are sent: an account that was removed and connected again has a new id, and the old id
  // (hidden on this page) made the server answer 404 on every save.
  const savableAccountIds = () => keepKnownAccountIds(selectedAccountIds, allAccounts.map((a) => a.id), accountsLoaded);

  // The lead sheet the campaign stored was deleted: the server refuses an id that is not in the workspace (404 "Lead sheet not
  // found") on every save and on Start, so the dead id is not sent. The person is told and picks another sheet (or goes on without).
  const leadSheetGone = isDeadReference(campaign?.lead_sheet_id, leadSheets.map((s) => s.id), sheetsLoaded);

  const buildCampaignPayload = () => ({
    workspace_id: workspaceId!,
    name: campaign.name,
    linkedinAccountId: savableAccountIds()[0] ?? null,
    linkedinAccountIds: savableAccountIds(),
    ...(campaign.lead_sheet_id && !leadSheetGone
      ? {
          leadSheetId: campaign.lead_sheet_id,
          sourceType: campaign.source_type,
          leadSheetType: campaign.lead_sheet_type,
        }
      : {}),
    messageTemplate: campaign.message_template,
    followUpMessages: campaign.followUpMessages ?? campaign.follow_up_messages ?? undefined,
    enableReactToPost: campaign.enable_react_to_post,
    reactDelayDays: campaign.react_delay_days,
    enableEndorseSkill: campaign.enable_endorse_skill,
    endorseDelayDays: campaign.endorse_delay_days,
    enableWithdrawRequest: campaign.enable_withdraw_request,
    withdrawDelayDays: campaign.withdraw_delay_days,
    scheduleTimezone: campaign.schedule_timezone,
    workingHours: (campaign as any).working_hours,
    enableAiConversation: campaign.enable_ai_conversation,
    aiConversationGoal: campaign.ai_conversation_goal,
    aiConversationMaxExchanges: campaign.ai_conversation_max_exchanges,
    aiConversationSystemInstructions: campaign.ai_conversation_system_instructions,
  });

  // `opts` (not a bare boolean) because this is also used as an onClick handler, which passes the click event.
  const handleSave = async (opts?: { quiet?: boolean }): Promise<boolean> => {
    if (!campaign || !campaignId || !workspaceId) return false;
    setIsSaving(true);
    const { data, error } = await campaignsApi.update(campaignId, buildCampaignPayload());
    setIsSaving(false);
    if (error) {
      toast.error("Failed to save campaign", { description: error.message });
      return false;
    }
    if (!opts?.quiet) toast.success("Campaign saved successfully");
    if (data) {
      const savedIds = savableAccountIds();
      setCampaign(data as unknown as Campaign);
      setSelectedAccountIds(savedIds);
      setBaseline(snapshotOf(data, savedIds));
    }
    queryClient.invalidateQueries({ queryKey: campaignOverviewKeys.all(workspaceId) });
    return true;
  };

  // Throw away what the page-level save would have persisted: reload the campaign from the server.
  const handleDiscard = async () => {
    if (!campaignId || !workspaceId) return;
    const { data, error } = await campaignsApi.get(campaignId, workspaceId);
    if (error || !data) {
      toast.error("Could not discard the changes", { description: error?.message });
      return;
    }
    const ids = accountIdsOf(data);
    setCampaign(data as unknown as Campaign);
    setSelectedAccountIds(ids);
    setBaseline(snapshotOf(data, ids));
  };

  const handleRename = (name: string) => setCampaign((c: any) => (c ? { ...c, name } : c));

  // Pause or resume from the header. Only the status is merged back: the response must not overwrite unsaved edits.
  const handleToggleStatus = async () => {
    if (!campaign || !campaignId || !workspaceId) return;
    const next = campaign.status === "active" ? "paused" : "active";
    setStatusBusy(true);
    const { data, error } = await campaignsApi.update(campaignId, { workspace_id: workspaceId, status: next } as any);
    setStatusBusy(false);
    if (error) {
      toast.error(`Could not ${next === "active" ? "resume" : "pause"} the campaign`, { description: error.message });
      return;
    }
    toast.success(next === "active" ? "Campaign resumed" : "Campaign paused");
    setCampaign((c: any) => (c ? { ...c, status: (data as any)?.status ?? next } : c));
    queryClient.invalidateQueries({ queryKey: campaignOverviewKeys.all(workspaceId) });
  };

  // Moves to a tab. Opening Schedule starts the short window in which the tab's own defaults are not counted as edits.
  const goTab = (tab: string) => {
    if (tab === "schedule") scheduleSeedUntil.current = Date.now() + 1500;
    setCurrentTab(tab);
  };

  // A lead group from the stuck panel opens the Audience tab on that status.
  const openAudienceFor = (status: string) => {
    setLeadsStatusFilter(status);
    goTab("audience");
  };

  const handleNextTab = async () => {
    const tabOrder = [
      "targeting",
      "audience",
      "campaign-flow",
      "bot",
      "schedule",
      "preview",
    ];
    const idx = tabOrder.indexOf(currentTab || "");
    if (idx >= 0 && idx < tabOrder.length - 1) {
      // "Save & Next" used to only change tab and save nothing, so settings changed on the way (schedule, flow,
      // AI) were lost unless the person also pressed a separate save button. Save first; stay put if it fails.
      if (!(await handleSave({ quiet: true }))) return;
      goTab(tabOrder[idx + 1]);
    }
  };

  const startCampaign = async () => {
    if (!campaign || !campaignId || !workspaceId) return;
    if (followUpProblem) {
      // The API refuses this too; say why before anything is saved.
      toast.error("Can't start yet", { description: followUpProblem });
      goTab("campaign-flow");
      return;
    }
    if (selectedAccountIds.length === 0) {
      toast.error("Can't start yet", { description: "Select the LinkedIn account this campaign should send from." });
      return;
    }
    const hoursProblem = workingHoursProblem((campaign as any).working_hours);
    if (hoursProblem) {
      toast.error("Can't start yet", { description: hoursProblem });
      goTab("schedule");
      return;
    }
    setIsSaving(true);
    setIsStarting(true);

    // First save all current settings
    const { error: saveError } = await campaignsApi.update(campaignId, buildCampaignPayload());

    if (saveError) {
      setIsSaving(false);
      setIsStarting(false);
      toast.error("Failed to save campaign", { description: saveError.message });
      return;
    }

    // Then start the campaign
    const { data, error } = await campaignsApi.update(campaignId, {
      workspace_id: workspaceId,
      status: "active",
      startDate: new Date().toISOString(),
    });
    setIsSaving(false);
    setIsStarting(false);
    if (error) {
      toast.error("Failed to start campaign", { description: error.message });
    } else {
      toast.success("Campaign started!");
      if (data) setCampaign(data as unknown as Campaign);
      navigate("/campaigns");
    }
  };

  if (isLoading) {
    return <PageLoader />;
  }

  if (!campaign) {
    return (
      <div className="text-center py-10">
        <p className="text-muted-foreground mb-4">Campaign not found.</p>
        <Button onClick={() => navigate("/campaigns")}>Go to Campaigns</Button>
      </div>
    );
  }

  // With a lead sheet the targeting tabs run in lead-sheet mode (as on the Lead Sheet page): imports go to the
  // sheet. Before it exists (a moment, while it is being created) they get the campaign only.
  const targetingScope = campaign.lead_sheet_id
    ? { isLeadSheet: true, leadSheetId: campaign.lead_sheet_id, campaign: { id: campaign.lead_sheet_id } }
    : { campaign: { id: campaignId ?? undefined } };
  const targetingAccount = (() => {
    const a = selectedAccountIds[0] ? allAccounts.find((x) => x.id === selectedAccountIds[0]) : undefined;
    return a
      ? { id: (a as any).account_id || (a as any).unipileAccountId || a.id, name: a.account_name }
      : null;
  })();
  const targetingAccounts = allAccounts.map((a) => ({
    id: (a as any).account_id || (a as any).unipileAccountId || a.id,
    name: a.account_name,
  }));
  const onTargetingImported = () => {
    if (currentTab === "audience") loadLeads(false);
  };

  // Tab definitions (exactly mirrors agency structure)
  const setupTabs = campaign.lead_sheet_id && !targetingPinned
    ? [
        { value: "overview", label: "Overview" },
        { value: "audience", label: "Audience" },
        { value: "campaign-flow", label: "Campaign Flow" },
        { value: "bot", label: "Bot" },
        { value: "schedule", label: "Schedule" },
        { value: "preview", label: "Preview" },
      ]
    : [
        { value: "overview", label: "Overview" },
        { value: "targeting", label: "Targeting" },
        { value: "audience", label: "Audience" },
        { value: "campaign-flow", label: "Campaign Flow" },
        { value: "bot", label: "Bot" },
        { value: "schedule", label: "Schedule" },
        { value: "preview", label: "Preview" },
      ];

  const dashboardTabs = [
    { value: "overview", label: "Overview" },
    { value: "audience", label: "Audience" },
    { value: "campaign-flow", label: "Campaign Flow" },
    { value: "bot", label: "Bot" },
    { value: "schedule", label: "Schedule" },
    { value: "funnel", label: "Funnel" },
  ];

  const tabsToShow = campaign.status === "draft" ? setupTabs : dashboardTabs;

  // The draft checklist: the same three blocking rules Start enforces, plus advice.
  const setupItems = buildSetupChecklist({
    senderNames: selectedAccounts.map((a) => a.account_name),
    hasLeadSheet: !!campaign.lead_sheet_id,
    leadSheetName: (leadSheet as any)?.name,
    leadCount: leadSheetGone ? 0 : leadsTotal || (leadSheet as any)?.lead_count || campaign.total_leads || 0,
    messageTemplate: campaign.message_template,
    followUpProblem,
    workingHours: (campaign as any).working_hours,
    usesDeckLink: deckLinkUsed,
    hasDeck,
  });
  const blockers = startBlockers(setupItems);
  const isDraft = campaign.status === "draft";

  return (
    <PageContainer width="wide" className="gap-4">
      <div className="flex min-w-0 flex-col gap-4">
        <CampaignHeader
          campaign={campaign}
          selectedAccounts={selectedAccounts}
          allAccounts={allAccounts}
          onAccountChange={handleAccountChange}
          onDeleteCampaign={handleDeleteCampaign}
          overview={overviewRow}
          onRename={handleRename}
          onToggleStatus={handleToggleStatus}
          statusBusy={statusBusy}
          onStart={startCampaign}
          startBlockedBy={blockers.map((b) => b.label.toLowerCase())}
          isStarting={isStarting}
          onOpenTab={goTab}
        />

        <ShowMeBanner where={{ connection_note: "Campaign Flow", follow_ups: "Campaign Flow", schedule: "Schedule", daily_limit: "Schedule" }} hint="It is a draft. Review it and press Start when you are ready." />

        {!isDraft && <FollowUpReviewBar campaignId={campaign.id} />}

        {leadSheetGone && (
          <Alert className="mb-4 border-amber-300 bg-amber-50" data-testid="lead-sheet-gone-warning">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3 text-amber-900">
              <span>
                <strong>The lead sheet of this campaign was deleted.</strong> Saving still works and leaves that setting as it is.
                {isDraft
                  ? " Choose another lead sheet to give the campaign people to contact, or carry on without one."
                  : " This campaign is no longer a draft, so its lead sheet cannot be changed here."}
              </span>
              {isDraft && (
                <Button variant="outline" size="sm" onClick={() => goTab("audience")}>
                  Choose another lead sheet
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {followUpProblem && (
          <Alert className="mb-4 border-amber-300 bg-amber-50" data-testid="follow-up-warning">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3 text-amber-900">
              <span>
                <strong>No follow-up message.</strong> {followUpProblem}
              </span>
              <Button variant="outline" size="sm" onClick={() => goTab("campaign-flow")}>
                Open Campaign Flow
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {!isDraft && deckLinkUsed && hasDeck === false && (
          <Alert className="mb-4 border-amber-300 bg-amber-50" data-testid="deck-link-warning">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3 text-amber-900">
              <span>
                <strong>No pitch deck.</strong> {DECK_MISSING_MESSAGE}
              </span>
              <Button variant="outline" size="sm" asChild>
                <Link to={RAISE_PROFILE_PATH}>Upload your deck</Link>
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <Tabs value={currentTab || "overview"} onValueChange={goTab}>
          {/* One row that scrolls sideways on a phone, instead of a grid whose labels overlap */}
          <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
            <TabsList className="w-max min-w-full justify-start md:min-w-0">
              {tabsToShow.map((tab) => (
                <TabsTrigger key={tab.value} value={tab.value} className="shrink-0">
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {/* Overview tab - show for all campaigns */}
          <TabsContent value="overview" className="space-y-4">
            <CampaignDashboard
              campaign={campaign}
              topSlot={
                <>
                  {isDraft && <CampaignSetupChecklist items={setupItems} onOpenTab={(t: SetupTab) => goTab(t)} onStart={startCampaign} isStarting={isStarting} />}
                  <CampaignFunnelSummary campaignId={campaign.id} canOpenFunnel={!isDraft} onOpenFunnel={() => goTab("funnel")} />
                </>
              }
              stuckSlot={isDraft ? undefined : <StuckLeadsPanel campaignId={campaign.id} onOpenAudience={openAudienceFor} />}
            />
            <LinkedTasks entityType="campaign" entityId={campaign.id} entityLabel={campaign.name} />
          </TabsContent>

          {campaign.status === "draft" && (
            <TabsContent value="targeting">
              {effectiveCampaignType === "icp_daily" && leadSheet ? (
                // The people of this campaign come from its Daily ICP leads sheet: who to look for is set there, and each day's new people enter by themselves.
                <DailyIcpPanel
                  leadSheet={leadSheet as any}
                  workspaceId={workspaceId}
                  onChanged={() => { if (campaign.lead_sheet_id && workspaceId) void leadsApi.getLeadSheet(campaign.lead_sheet_id, workspaceId).then(({ data }) => { if (data) setLeadSheet(toLeadSheetState(data)); }); }}
                />
              ) : effectiveCampaignType === "sales_navigator" ? (
                <SalesNavTargetingTab
                  {...(targetingScope as any)}
                  account={targetingAccount}
                  accounts={targetingAccounts}
                  onAccountChange={handleTargetingAccountChange}
                  onLeadsImported={onTargetingImported}
                />
              ) : effectiveCampaignType === "url_search" ? (
                <UrlTargetingTab
                  {...(targetingScope as any)}
                  account={targetingAccount}
                  accounts={targetingAccounts}
                  onAccountChange={handleTargetingAccountChange}
                  onLeadsImported={onTargetingImported}
                />
              ) : effectiveCampaignType === "post_engagers" ? (
                <PostEngagersTargetingTab
                  {...(targetingScope as any)}
                  workspaceId={workspaceId ?? undefined}
                  account={targetingAccount}
                  accounts={targetingAccounts}
                  onAccountChange={handleTargetingAccountChange}
                  onLeadsImported={onTargetingImported}
                />
              ) : (
                <TargetingTab
                  {...(targetingScope as any)}
                  account={targetingAccount}
                  accounts={targetingAccounts}
                  onAccountChange={handleTargetingAccountChange}
                  onLeadsImported={onTargetingImported}
                />
              )}
            </TabsContent>
          )}

          <TabsContent value="audience" className="space-y-4">
            <LeadSheetSelector
              campaign={campaign}
              leadSheet={leadSheet}
              leadSheets={leadSheets}
              onLeadSheetChange={handleLeadSheetChange}
            />
            <AudienceTab
              leads={leads as any}
              totalLeads={leadsTotal}
              hasMore={leads.length < leadsTotal}
              onLoadMore={() => loadLeads(true)}
              isLoading={leadsLoading}
              error={leadsError}
              onRetry={() => loadLeads(leadsRetryAppendRef.current)}
              leadsSortBy={leadsSortBy}
              setLeadsSortBy={handleLeadsSortChange}
              statusFilter={leadsStatusFilter}
              onStatusFilterChange={handleLeadsStatusFilterChange}
              search={leadsSearch}
              onSearchChange={handleLeadsSearchChange}
              statusCounts={leadsStatusCounts}
              onOpenLead={(l) => setOpenLead(l as unknown as Lead)}
              leadSheetId={leadSheet?.id}
              leadSheetName={leadSheet?.name}
              onLeadsChanged={() => loadLeads(false)}
            />
            <LeadDetailsDrawer
              lead={openLead as any}
              onClose={() => setOpenLead(null)}
              onNotesSaved={(id, notes) => setLeads((prev) => prev.map((l: any) => (l.id === id ? { ...l, notes } : l)))}
            />
          </TabsContent>

          <TabsContent value="campaign-flow">
            <CampaignFlowTab
              campaign={campaign}
              setCampaign={setCampaign}
              account={selectedAccounts[0] as any}
              flowSteps={flowSteps}
              setFlowSteps={setFlowSteps}
              onFlowStepsChange={setFlowSteps}
              leadSheet={leadSheet}
            />
          </TabsContent>

          <TabsContent value="bot">
            <Suspense fallback={<PageLoader />}>
              <CampaignBotTab campaign={campaign} setCampaign={setCampaign} />
            </Suspense>
          </TabsContent>

          {campaign.status !== "draft" && (
            <TabsContent value="funnel">
              <Suspense fallback={<PageLoader size="section" />}>
                <FunnelTab campaignId={campaign.id} />
              </Suspense>
            </TabsContent>
          )}

          <TabsContent value="schedule">
            {/* stamps the moment the tab mounts, before ScheduleTab's own mount effect seeds its defaults */}
            <SeedStamp onStamp={() => { scheduleSeedUntil.current = Date.now() + 1500; }} />
            <ScheduleTab campaign={campaign} setCampaign={scheduleSetCampaign} />
          </TabsContent>

          {campaign.status === "draft" && (
            <TabsContent value="preview">
              <PreviewTab
                campaign={campaign}
                leads={leads as any}
                totalLeads={leadsTotal || (leadSheet as any)?.lead_count || undefined}
                leadSheetName={(leadSheet as any)?.name}
                onEdit={(tabName: string) => {
                  const tabMap: Record<string, string> = {
                    Targeting: "targeting",
                    Audience: "audience",
                    "Campaign flow": "campaign-flow",
                    Schedule: "schedule",
                  };
                  goTab(tabMap[tabName] || "audience");
                }}
              />
            </TabsContent>
          )}
        </Tabs>

        <RecordComments entityType="campaign" entityId={campaign.id} />
      </div>

      {/* Sticky bar: unsaved changes on a running campaign, or the step buttons while setting a draft up. Nothing floats over the content. */}
      {isDraft ? (
        currentTab !== "overview" && (
          <SetupStepBar isSaving={isSaving} onNext={handleNextTab} onStart={startCampaign} atPreview={currentTab === "preview"} startBlockedBy={blockers.map((b) => b.label.toLowerCase())} />
        )
      ) : (
        <UnsavedChangesBar changes={changes} isSaving={isSaving} onSave={() => handleSave()} onDiscard={handleDiscard} />
      )}
    </PageContainer>
  );
}

/** Runs `onStamp` in its mount effect. Rendered before a tab so its stamp lands before that tab's own mount effects. */
function SeedStamp({ onStamp }: { onStamp: () => void }) {
  useEffect(onStamp, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
