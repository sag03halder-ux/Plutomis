"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AiCreatedBadge } from "@/components/copilot/AiCreatedBadge";
import { ShowMeBanner } from "@/components/copilot/ShowMeBanner";
import {
  Target,
  Users,
  Search,
  ExternalLink,
  Compass,
  Heart,
  Upload,
  UserCheck,
  Send,
  Rss,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { leadsApi } from "@/lib/api/leads-api";
import { accountsApi } from "@/lib/api/accounts-api";
import { feedApi } from "@/lib/api/feed-api";
import { toast } from "sonner";
import type { LinkedinAccount } from "@plutomis/shared-types";
import TargetingTab from "@/components/campaigns/TargetingTab";
import SalesNavTargetingTab from "@/components/campaigns/SalesNavTargetingTab";
import UrlTargetingTab from "@/components/campaigns/UrlTargetingTab";
import CsvImportTab from "@/components/leads/CsvImportTab";
import { ImportHistory } from "@/components/lists/ImportHistory";
import { PageContainer, PageHeader, EmptyState, Tag } from "@/components/ds";
import LeadDetailsDrawer from "@/components/leads/LeadDetailsDrawer";
import { ImportBanner } from "@/components/leadsheet/ImportBanner";
import { PeopleTab } from "@/components/leadsheet/PeopleTab";
import { SettingsTab } from "@/components/leadsheet/SettingsTab";
import { formatSheetType } from "@/components/leadsheet/sheet-model";
import { ExistingConnectionsPanel, FeedAutomationPanel, IncomingInvitationsPanel, SentRequestsPanel, type SourceSheet } from "@/components/leadsheet/SourceTabs";
import PostEngagersTargetingTab from "@/components/campaigns/PostEngagersTargetingTab";
import DailyIcpPanel from "@/components/leads/DailyIcpPanel";
import { normalizeLeadSheetType } from "@/lib/leadSheetType";

/** Matches the shape returned by formatLeadSheetForLegacy (flat snake_case) */
interface LeadSheetRecord {
  id: string;
  name: string;
  source_type: string;
  type: string;
  workspace_id: string;
  campaign_id: string | null;
  linkedin_account_id: string | null;
  linkedin_account_ids: string | null;
  source_post_id: string | null;
  import_status: string | null;
  import_progress: number | null;
  import_target_count: number | null;
  import_last_error: string | null;
  lead_count: number;
  keywords: string | null;
  selected_filters: string | null;
  search_url: string | null;
  post_url: string | null;
  sales_nav_url: string | null;
  sales_nav_filters: string | null;
  urls: string | null;
  created_at: string | null;
  updated_at: string | null;
  $id: string;
  $createdAt: string | null;
  $updatedAt: string | null;
}

const typeIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  sales_navigator: Compass,
  linkedin_search: Search,
  post_engagers: Heart,
  feed_automation: Rss,
  incoming_invitations: UserCheck,
  url_search: ExternalLink,
  custom_list: Upload,
  sent_connection_requests: Send,
  existing_connections: Users,
  icp_daily: Sparkles,
};

const NON_UPDATABLE_LEAD_SHEET_FIELDS = new Set([
  "id",
  "$id",
  "$createdAt",
  "$updatedAt",
  "$collectionId",
  "$databaseId",
  "$permissions",
  "total_leads",
  "type",
  "status",
  "_isLeadSheet",
]);

function buildSafeLeadSheetUpdatePayload(_currentLeadSheet: Record<string, unknown>, incomingData: Record<string, unknown>) {
  if (!incomingData || typeof incomingData !== "object") return {};

  const knownWritableKeys = new Set([
    "name",
    "linkedin_account_id",
    "linkedin_account_ids",
    "workspace_id",
    "source_type",
    "source_post_id",
    "keywords",
    "selected_filters",
    "post_url",
    "sales_nav_url",
    "sales_nav_filters",
    "search_url",
    "urls",
    "enable_inmail",
    "inmail_subject",
    "lead_count",
    "import_status",
    "import_progress",
    "import_target_count",
    "import_last_error",
    "import_last_updated",
  ]);

  return Object.entries(incomingData).reduce<Record<string, unknown>>((acc, [key, value]) => {
    if (NON_UPDATABLE_LEAD_SHEET_FIELDS.has(key)) return acc;
    if (value === undefined) return acc;
    if (knownWritableKeys.has(key)) {
      acc[key] = value;
    }
    return acc;
  }, {});
}

const LEADS_PAGE_SIZE = 50;

export default function LeadSheetDetailsPage() {
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const params = useParams();
  const sheetId = params.id;

  const [leadSheet, setLeadSheet] = useState<LeadSheetRecord | null>(null);
  const [leads, setLeads] = useState<Record<string, unknown>[]>([]);
  const [accounts, setAccounts] = useState<LinkedinAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState<LinkedinAccount | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The tab is in the URL (?tab=people|add|imports|settings) so a link opens it. With no tab in the URL a list that already holds
  // people opens on them, and an empty one opens on adding people (it used to always open on an empty search form).
  const [searchParams, setSearchParams] = useSearchParams();
  const TAB_BY_PARAM: Record<string, string> = { people: "leads", add: "targeting", imports: "imports", settings: "overview" };
  const PARAM_BY_TAB: Record<string, string> = { leads: "people", targeting: "add", imports: "imports", overview: "settings" };
  const [currentTab, setCurrentTabState] = useState<string>(TAB_BY_PARAM[searchParams.get("tab") ?? ""] ?? "");
  const setCurrentTab = (tab: string) => {
    setCurrentTabState(tab);
    setSearchParams((cur) => {
      const n = new URLSearchParams(cur);
      n.set("tab", PARAM_BY_TAB[tab] ?? "people");
      return n;
    }, { replace: true });
  };

  const [_keywords, _setKeywords] = useState<unknown[]>([]);
  const [_selectedFilters, _setSelectedFilters] = useState<Record<string, unknown[]>>({});
  const [isSyncingInvitations, setIsSyncingInvitations] = useState(false);
  const [isSyncingSentRequests, setIsSyncingSentRequests] = useState(false);
  const [isImportingConnections, setIsImportingConnections] = useState(false);
  const [isRunningFeedAutomation, setIsRunningFeedAutomation] = useState(false);
  const [isLeadsLoading, setIsLeadsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [openLead, setOpenLead] = useState<Record<string, unknown> | null>(null);
  const [leadsTotal, setLeadsTotal] = useState(0);
  const [leadsLoadError, setLeadsLoadError] = useState<string | null>(null);
  // Newest request wins; the count and in-flight flag keep infinite scroll from asking for the same rows twice.
  const leadsRequestRef = useRef(0);
  const leadsCountRef = useRef(0);
  const leadsMoreInFlightRef = useRef(false);
  // Held in state (callback refs): the Leads tab mounts after the data loads, and the observer below has to
  // notice the nodes appearing.
  const [leadsListNode, setLeadsListNode] = useState<HTMLDivElement | null>(null);
  const [leadsSentinelNode, setLeadsSentinelNode] = useState<HTMLDivElement | null>(null);

  const isMounted = useRef(true);
  const syncPollInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const importPollInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const importTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      if (syncPollInterval.current) clearInterval(syncPollInterval.current);
      if (importPollInterval.current) clearInterval(importPollInterval.current);
      if (importTimeout.current) clearTimeout(importTimeout.current);
    };
  }, []);

  // Leads load LEADS_PAGE_SIZE at a time: the first batch here, the rest as the list is scrolled
  // (`append`). A reload (after an import finishes) starts from the top again.
  const fetchAllLeads = useCallback(async (id: string, append = false) => {
    if (append && leadsMoreInFlightRef.current) return;
    const requestId = ++leadsRequestRef.current;
    leadsMoreInFlightRef.current = append;
    setLeadsLoadError(null);
    if (append) setIsLoadingMore(true);
    else setIsLeadsLoading(true);
    try {
      const { data: pageData, error: pageError } = await leadsApi.listPage({
        workspaceId: workspaceId!,
        leadSheetId: id,
        orderBy: "-$createdAt",
        limit: LEADS_PAGE_SIZE,
        offset: append ? leadsCountRef.current : 0,
      });
      if (requestId !== leadsRequestRef.current) return; // superseded by a newer request
      if (pageError || !pageData) throw new Error(pageError?.message || "Could not load leads");
      // Map backend snake_case fields to the camelCase shape the renderer expects,
      // with full fallback chains so missing keys never produce "Unknown" names.
      const mapped = (pageData.leads as any[]).map((lead: any) => ({
        id: lead.id,
        name:
          lead.name ||
          (lead.first_name && lead.last_name
            ? `${lead.first_name} ${lead.last_name}`
            : lead.firstName && lead.lastName
              ? `${lead.firstName} ${lead.lastName}`
              : lead.fullName || "Unknown"),
        title: lead.title || lead.headline || lead.occupation || "",
        headline: lead.headline || lead.occupation || "",
        location: lead.location || "",
        status: lead.status || lead.connectionStatus || "pending",
        importedAt:
          lead.created_at || lead.createdAt || lead.importedAt || new Date().toISOString(),
        profile_picture_url:
          lead.profile_picture_url || lead.profilePictureUrl || "",
        profile_url: lead.profile_url || lead.profileUrl || "",
        email: lead.email || "",
        company:
          lead.current_company || lead.currentCompany || lead.company || "",
        // the score columns were dropped here, so every lead on this page read "n/a" while the same lead had a score elsewhere
        total_score: lead.total_score ?? null,
        score_grade: lead.score_grade ?? null,
      })) as unknown as Record<string, unknown>[];
      setLeads((prev) => {
        let next = mapped;
        if (append) {
          // Leads imported while scrolling shift the offsets: never show one twice.
          const seen = new Set(prev.map((l) => l.id));
          next = [...prev, ...mapped.filter((l) => !seen.has(l.id))];
        }
        leadsCountRef.current = next.length;
        return next;
      });
      setLeadsTotal(pageData.total);
    } catch (err) {
      if (requestId !== leadsRequestRef.current) return;
      console.error("Failed to fetch leads:", err);
      // Keep what is on screen and say so, rather than claiming the sheet is empty.
      setLeadsLoadError(err instanceof Error ? err.message : "Could not load leads");
    } finally {
      if (requestId === leadsRequestRef.current) {
        leadsMoreInFlightRef.current = false;
        setIsLeadsLoading(false);
        setIsLoadingMore(false);
      }
    }
  }, [workspaceId]);

  const hasMoreLeads = leads.length < leadsTotal;

  // Load the next batch when the end of the list scrolls into view. Rebuilt after each batch so a
  // list that still does not fill the box keeps loading; paused on an error (Retry resumes).
  useEffect(() => {
    const node = leadsSentinelNode;
    if (!node || !sheetId || !hasMoreLeads || isLeadsLoading || isLoadingMore || leadsLoadError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) fetchAllLeads(sheetId, true);
      },
      { root: leadsListNode, rootMargin: "0px 0px 200px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMoreLeads, isLeadsLoading, isLoadingMore, leadsLoadError, leads.length, sheetId, fetchAllLeads, leadsSentinelNode, leadsListNode]);

  const loadLeadSheet = useCallback(async () => {
    if (!sheetId || !workspaceId) {
      setError("No lead sheet ID or workspace");
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    try {
      const [sheetResult, accountsResult] = await Promise.all([
        leadsApi.getLeadSheet(sheetId, workspaceId),
        accountsApi.listLinkedInAccounts({ workspace_id: workspaceId }),
      ]);

      if (sheetResult.error || !sheetResult.data) {
        throw new Error(sheetResult.error?.message || "Failed to load lead sheet");
      }

      const ls = sheetResult.data as unknown as LeadSheetRecord;
      setLeadSheet(ls);
      if (accountsResult.error) {
        // an account list that failed to load is not "no accounts": keep what the page had, so the list's account does not read as removed
        toast.error("Could not load your LinkedIn accounts", { description: accountsResult.error.message });
      } else {
        const loaded = accountsResult.data || [];
        setAccounts(loaded);
        setSelectedAccount(loaded.find((a: LinkedinAccount) => a.id === ls.linkedin_account_id) || null);
      }

      if (ls.keywords) {
        try {
          const parsed = typeof ls.keywords === "string"
            ? JSON.parse(ls.keywords as string)
            : ls.keywords;
          _setKeywords(Array.isArray(parsed) ? parsed : []);
        } catch {
          _setKeywords([]);
        }
      }

      if (ls.selected_filters) {
        try {
          const parsed = typeof ls.selected_filters === "string"
            ? JSON.parse(ls.selected_filters as string)
            : ls.selected_filters;
          _setSelectedFilters(typeof parsed === "object" ? parsed as Record<string, unknown[]> : {});
        } catch {
          _setSelectedFilters({});
        }
      }

      await fetchAllLeads(sheetId);
      setError(null);
    } catch (err: unknown) {
      console.error("Failed to load lead sheet:", err);
      setError(err instanceof Error ? err.message : "Failed to load lead sheet");
      setLeadSheet(null);
    } finally {
      setIsLoading(false);
    }
  }, [sheetId, workspaceId, fetchAllLeads]);

  useEffect(() => {
    loadLeadSheet();
  }, [loadLeadSheet]);

  useEffect(() => {
    if (!leadSheet || !sheetId) return;

    if (leadSheet.import_status === "in_progress") {
      const interval = setInterval(async () => {
        if (!isMounted.current) {
          clearInterval(interval);
          return;
        }
        try {
          const updated = await leadsApi.getLeadSheet(sheetId, workspaceId!);
          if (!isMounted.current) return;

          if (updated.data) {
            setLeadSheet(updated.data as unknown as LeadSheetRecord);
          }

          if ((updated.data as unknown as LeadSheetRecord)?.import_status !== "in_progress") {
            clearInterval(interval);
            await fetchAllLeads(sheetId);
          }
        } catch (err) {
          console.error("Error polling lead sheet:", err);
        }
      }, 2000);

      return () => clearInterval(interval);
    }
  }, [leadSheet?.import_status, sheetId, workspaceId, fetchAllLeads]);



  const handleUpdateLeadSheet = async (data: Record<string, unknown>): Promise<boolean> => {
    if (!leadSheet) return false;
    try {
      const updateData = buildSafeLeadSheetUpdatePayload(leadSheet as unknown as Record<string, unknown>, data);
      if (Object.keys(updateData).length === 0) return true;

      // `leadsApi` never throws, it answers { data, error }: not reading `error` made a refused save look saved (the value came back
      // unchanged on the next load, with no message).
      const { error: updateError } = await leadsApi.updateLeadSheet(leadSheet.id, { ...updateData, workspace_id: workspaceId ?? undefined });
      if (updateError) {
        toast.error("Could not update the list", { description: updateError.message });
        return false;
      }
      await loadLeadSheet();
      return true;
    } catch (err) {
      console.error("Failed to update lead sheet:", err);
      toast.error("Failed to update lead sheet");
      return false;
    }
  };

  // Says why a run did not start, instead of returning without a word: the list has no LinkedIn account (it was removed, or none was
  // ever chosen), so the button the person pressed would otherwise do nothing.
  const sayNoAccount = () => {
    toast.error("Choose a LinkedIn account first", {
      description: leadSheet?.linkedin_account_id
        ? "The LinkedIn account of this list was removed. Choose another one in the list's Settings."
        : "This list has no LinkedIn account. Choose one in the list's Settings.",
    });
  };

  // Starts an import or sync on the server and follows it until it is no longer in progress. `leadsApi` never throws: it answers
  // { data, error }, so the error of the start call and of every progress check is read here. (Treating a missing answer as "finished"
  // showed a failed import as "done, nothing found".)
  const runSheetImport = async (opts: {
    start: () => Promise<{ data: unknown; error: { message: string } | null }>;
    pollRef: { current: ReturnType<typeof setInterval> | null };
    setBusy: (busy: boolean) => void;
    failureTitle: string;
  }) => {
    if (!leadSheet) return;
    const { start, pollRef, setBusy, failureTitle } = opts;
    setBusy(true);
    if (pollRef.current) clearInterval(pollRef.current);
    if (importTimeout.current) clearTimeout(importTimeout.current);
    const stop = () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
      if (importTimeout.current) {
        clearTimeout(importTimeout.current);
        importTimeout.current = null;
      }
      if (isMounted.current) setBusy(false);
    };

    const started = await start();
    const startError = started.error?.message ?? (((started.data as { success?: boolean; error?: string } | null)?.success === false) ? (started.data as { error?: string }).error || "The server refused the request" : null);
    if (startError) {
      toast.error(failureTitle, { description: startError });
      if (isMounted.current) setBusy(false);
      return;
    }

    let failedChecks = 0;
    pollRef.current = setInterval(async () => {
      if (!isMounted.current) {
        if (pollRef.current) clearInterval(pollRef.current);
        return;
      }
      const updated = await leadsApi.getLeadSheet(leadSheet.id, workspaceId!);
      if (!isMounted.current) return;
      if (updated.error || !updated.data) {
        // one failed check is a hiccup; three in a row means the progress cannot be read, and that is not "finished"
        failedChecks += 1;
        if (failedChecks >= 3) {
          stop();
          toast.error("Could not check the progress", { description: updated.error?.message || "The list did not answer. Reload the page to see where it stands." });
        }
        return;
      }
      failedChecks = 0;
      const record = updated.data as unknown as LeadSheetRecord;
      setLeadSheet(record);
      if (record.import_status !== "in_progress") {
        stop();
        await loadLeadSheet();
        if (record.import_status === "failed" || record.import_status === "error") {
          toast.error(failureTitle, { description: (record as any).import_last_error || undefined });
        }
      }
    }, 2000);

    importTimeout.current = setTimeout(stop, 300000);
  };

  const handleSyncInvitations = async () => {
    if (!leadSheet || isSyncingInvitations) return;
    if (!selectedAccount) return sayNoAccount();
    await runSheetImport({
      start: () => leadsApi.importInvitations({ lead_sheet_id: leadSheet.id, account_id: selectedAccount.id }),
      pollRef: syncPollInterval,
      setBusy: setIsSyncingInvitations,
      failureTitle: "Could not sync the invitations",
    });
  };

  const handleImportConnections = async () => {
    if (!leadSheet || isImportingConnections) return;
    if (!selectedAccount) return sayNoAccount();
    await runSheetImport({
      start: () => leadsApi.importExistingConnections({ lead_sheet_id: leadSheet.id, account_id: selectedAccount.id }),
      pollRef: importPollInterval,
      setBusy: setIsImportingConnections,
      failureTitle: "Could not import the connections",
    });
  };

  const handleRunFeedAutomation = async () => {
    if (!leadSheet || isRunningFeedAutomation) return;
    if (!selectedAccount) return sayNoAccount();

    setIsRunningFeedAutomation(true);
    try {
      const { data, error } = await feedApi.runAutomation({
        workspace_id: workspaceId!,
        account_id: selectedAccount.id,
      });
      if (error) {
        toast.error("Feed automation failed to start", {
          description: error.message,
        });
        return;
      }
      const processed = (data as any)?.processed ?? (data as any)?.interacted ?? 0;
      toast.success(
        processed > 0
          ? `Feed automation processed ${processed} item${processed !== 1 ? "s" : ""}`
          : "Feed automation started",
      );
      await loadLeadSheet();
    } catch (err) {
      console.error("Failed to run feed automation:", err);
      toast.error("Failed to run feed automation");
    } finally {
      if (isMounted.current) setIsRunningFeedAutomation(false);
    }
  };

  const handleSyncSentRequests = async () => {
    if (!leadSheet || isSyncingSentRequests) return;
    if (!selectedAccount) return sayNoAccount();

    setIsSyncingSentRequests(true);

    try {
      const result = await leadsApi.syncSentRequests({
        account_id: selectedAccount.id,
        lead_sheet_id: leadSheet.id,
      });

      if (result.error) throw new Error(result.error.message);
      await loadLeadSheet();
    } catch (err: unknown) {
      console.error("Failed to sync sent requests:", err);
      toast.error(err instanceof Error ? err.message : "Failed to sync sent requests");
      await loadLeadSheet();
    } finally {
      if (isMounted.current) setIsSyncingSentRequests(false);
    }
  };

  const handleAccountChange = async (accountId: string) => {
    const newAccount = accounts.find(
      (a) =>
        a.id === accountId ||
        (a as any).account_id === accountId ||
        (a as any).unipileAccountId === accountId
    );
    const previous = selectedAccount;
    setSelectedAccount(newAccount || null);
    // the account only counts as changed once the server took it
    if (!(await handleUpdateLeadSheet({ linkedin_account_id: accountId }))) setSelectedAccount(previous);
  };

  // The create dialog stores URL search sheets as "linkedin_url_search" while this page's
  // tab switch (and typeIcons) key on "url_search". Normalize once so both spellings reach
  // the URL targeting tab instead of falling through to the generic LinkedIn search UI.
  const sheetType = normalizeLeadSheetType(leadSheet?.source_type || leadSheet?.type) || "";
  const effectiveTab = currentTab || (Number(leadSheet?.lead_count ?? 0) > 0 ? "leads" : "targeting");
  const TypeIcon = leadSheet ? (typeIcons[sheetType] || Target) : Target;

  if (isLoading) {
    return (
      <PageContainer width="wide">
        <div className="space-y-6" aria-busy="true" aria-label="Loading list">
          <div className="space-y-3">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-8 w-72" />
            <Skeleton className="h-4 w-96 max-w-full" />
          </div>
          <Skeleton className="h-10 w-80 max-w-full" />
          <div className="rounded-xl border bg-card p-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-3 border-b py-3 last:border-0">
                <Skeleton className="size-10 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-1/3" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </PageContainer>
    );
  }

  if (error || !leadSheet) {
    return (
      <PageContainer width="wide">
        <div className="mx-auto max-w-lg py-16">
          <EmptyState
            variant="error"
            title="List not found"
            description={error || "The list you're looking for doesn't exist or has been deleted."}
            action={{ label: "Back to lists", onClick: () => navigate("/lists") }}
          />
        </div>
      </PageContainer>
    );
  }

  const runSource = (): SourceSheet => leadSheet;
  const sourceProps = (busy: boolean, onRun: () => void) => ({
    sheet: runSource(),
    accounts,
    selectedAccount,
    busy,
    onRun,
    onAccountChange: handleAccountChange,
  });
  const peopleCount = Number(leadSheet.lead_count || 0);

  return (
    <PageContainer width="wide">
      <ShowMeBanner hint="The sheet only holds its search settings. Pick the filters and press Import yourself when you are ready." />
      <PageHeader
        title={leadSheet.name}
        status={
          <span className="flex flex-wrap items-center gap-2">
            <Tag>
              <TypeIcon className="size-3" aria-hidden /> {formatSheetType(leadSheet.source_type || leadSheet.type)}
            </Tag>
            <AiCreatedBadge type="lead_sheet" id={leadSheet.id} />
          </span>
        }
        breadcrumb={[{ label: "Lists", to: "/lists" }, { label: leadSheet.name }]}
        description={<>{peopleCount.toLocaleString()} {peopleCount === 1 ? "person" : "people"} · Created {leadSheet.created_at ? new Date(leadSheet.created_at).toLocaleDateString() : "N/A"}</>}
        actions={
          <>
            <Button asChild variant="outline" className="max-sm:h-11">
              <Link to={`/crm/people?view=outreach&sheet=${leadSheet.id}`}><Users /> Open in People</Link>
            </Button>
            <Button onClick={() => setCurrentTab("targeting")} className="max-sm:h-11">Add people</Button>
          </>
        }
      />

      {leadSheet.import_status === "in_progress" && (
        <ImportBanner leadCount={leadSheet.lead_count} target={leadSheet.import_target_count} />
      )}

      <Tabs value={effectiveTab} onValueChange={setCurrentTab} className="space-y-4">
        <div>
          <TabsList className="max-sm:h-11 max-sm:w-full">
            <TabsTrigger value="leads" className="max-sm:h-9 max-sm:flex-1 max-sm:px-1">People ({leadsTotal.toLocaleString()})</TabsTrigger>
            <TabsTrigger value="targeting" className="max-sm:h-9 max-sm:flex-1 max-sm:px-1">Add people</TabsTrigger>
            <TabsTrigger value="imports" className="max-sm:h-9 max-sm:flex-1 max-sm:px-1">Imports</TabsTrigger>
            <TabsTrigger value="overview" className="max-sm:h-9 max-sm:flex-1 max-sm:px-1">Settings</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="imports">
          <ImportHistory leadSheetId={leadSheet.id} />
        </TabsContent>

        <TabsContent value="targeting">
          {sheetType === "incoming_invitations" ? (
            <IncomingInvitationsPanel {...sourceProps(isSyncingInvitations, handleSyncInvitations)} />
          ) : sheetType === "existing_connections" ? (
            <ExistingConnectionsPanel {...sourceProps(isImportingConnections, handleImportConnections)} />
          ) : sheetType === "feed_automation" ? (
            <FeedAutomationPanel {...sourceProps(isRunningFeedAutomation, handleRunFeedAutomation)} />
          ) : sheetType === "sent_connection_requests" ? (
            <SentRequestsPanel {...sourceProps(isSyncingSentRequests, handleSyncSentRequests)} />
          ) : sheetType === "sales_navigator" ? (
            <SalesNavTargetingTab
              isLeadSheet
              campaign={leadSheet as any}
              leadSheetId={leadSheet.id}
              account={selectedAccount ? {
                id: (selectedAccount as any).account_id || selectedAccount.unipileAccountId || selectedAccount.id,
                name: selectedAccount.name || (selectedAccount as any).email || "Unnamed Account",
              } : null}
              accounts={accounts.map((a) => ({
                id: (a as any).account_id || a.unipileAccountId || a.id,
                name: a.name || (a as any).email || "Unnamed Account",
              }))}
              onAccountChange={handleAccountChange}
              onLeadsImported={() => loadLeadSheet()}
            />
          ) : sheetType === "url_search" ? (
            <UrlTargetingTab
              isLeadSheet
              leadSheetId={leadSheet.id}
              account={selectedAccount ? {
                id: (selectedAccount as any).account_id || selectedAccount.unipileAccountId || selectedAccount.id,
                name: selectedAccount.name || (selectedAccount as any).email || "Unnamed Account",
              } : null}
              accounts={accounts.map((a) => ({
                id: (a as any).account_id || a.unipileAccountId || a.id,
                name: a.name || (a as any).email || "Unnamed Account",
              }))}
              onAccountChange={handleAccountChange}
              onLeadsImported={() => loadLeadSheet()}
            />
          ) : sheetType === "icp_daily" ? (
            <DailyIcpPanel leadSheet={leadSheet as any} workspaceId={workspaceId} onChanged={() => loadLeadSheet()} />
          ) : sheetType === "custom_list" ? (
            <CsvImportTab leadSheetId={leadSheet.id} onLeadsImported={() => loadLeadSheet()} onViewPeople={() => setCurrentTab("leads")} />
          ) : sheetType === "post_engagers" ? (
            <PostEngagersTargetingTab
              isLeadSheet
              leadSheetId={leadSheet.id}
              account={selectedAccount ? {
                id: (selectedAccount as any).account_id || selectedAccount.unipileAccountId || selectedAccount.id,
                name: selectedAccount.name || (selectedAccount as any).email || "Unnamed Account",
              } : null}
              accounts={accounts.map((a) => ({
                id: (a as any).account_id || a.unipileAccountId || a.id,
                name: a.name || (a as any).email || "Unnamed Account",
              }))}
              onAccountChange={handleAccountChange}
              onLeadsImported={() => loadLeadSheet()}
              workspaceId={workspaceId ?? undefined}
            />
          ) : (
            <TargetingTab
              isLeadSheet
              leadSheetId={leadSheet.id}
              account={selectedAccount ? {
                id: (selectedAccount as any).account_id || selectedAccount.unipileAccountId || selectedAccount.id,
                name: selectedAccount.name || (selectedAccount as any).email || "Unnamed Account",
              } : null}
              accounts={accounts.map((a) => ({
                id: (a as any).account_id || a.unipileAccountId || a.id,
                name: a.name || (a as any).email || "Unnamed Account",
              }))}
              onAccountChange={handleAccountChange}
              onLeadsImported={() => loadLeadSheet()}
              campaign={{
                id: leadSheet.id,
                keywords: (() => {
                  try {
                    return leadSheet.keywords ? JSON.parse(leadSheet.keywords as string) : [];
                  } catch {
                    return [];
                  }
                })(),
                selected_filters: (() => {
                  try {
                    return leadSheet.selected_filters ? JSON.parse(leadSheet.selected_filters as string) : {};
                  } catch {
                    return {};
                  }
                })(),
                // `auto_import_count` is the desired auto-import target, NOT the current sheet size.
                // Previously this was `leadSheet.lead_count ?? 100`, which caused a sheet with 10
                // existing leads to default to "10" in the Auto Import box (and import only 10 more).
                auto_import_count: (leadSheet as any).auto_import_count ?? 100,
              }}
            />
          )}
        </TabsContent>

        <TabsContent value="leads">
          <PeopleTab
            leads={leads}
            total={leadsTotal}
            loading={isLeadsLoading}
            loadingMore={isLoadingMore}
            loadError={leadsLoadError}
            hasMore={hasMoreLeads}
            sheetType={sheetType}
            onOpen={setOpenLead}
            onRetry={() => sheetId && fetchAllLeads(sheetId, leads.length > 0 && leads.length < leadsTotal)}
            onLoadMore={() => sheetId && fetchAllLeads(sheetId, true)}
            onAdd={() => setCurrentTab("targeting")}
            listRef={setLeadsListNode}
            sentinelRef={setLeadsSentinelNode}
          />
        </TabsContent>

        <TabsContent value="overview">
          <SettingsTab
            sheet={leadSheet}
            sheetType={sheetType}
            accounts={accounts}
            selectedAccount={selectedAccount}
            onAccountChange={async (value) => {
              try {
                await handleUpdateLeadSheet({ linkedin_account_id: value });
              } catch (err) {
                console.error("Failed to update account:", err);
              }
            }}
          />
        </TabsContent>
      </Tabs>
      <LeadDetailsDrawer lead={openLead as any} onClose={() => setOpenLead(null)} />
    </PageContainer>
  );
}
