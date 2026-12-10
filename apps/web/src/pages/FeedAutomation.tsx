"use client";

/**
 * Auto comments (the page that used to be called Engagement, and Feed Automation before that): like and comment on your LinkedIn feed automatically.
 *
 * Top to bottom: the account, a status strip (running, or why not), then Activity, Settings and All accounts. Comments post
 * automatically; there is no approval step anywhere on this page. Pause applies at once and is not part of Save. Settings are
 * edited as a draft per account and saved from a sticky bar, and saving one account never discards edits made on another.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Radio } from "lucide-react";
import { toast } from "sonner";
import { isDeadReference } from "@/lib/dead-reference";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { PinnedBar } from "@/components/campaigns/PinnedBar";
import { ConfirmDialog, EmptyState, PageContainer, PageHeader, RouteTabs, SaveBar } from "@/components/ds";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { accountsApi } from "@/lib/api/accounts-api";
import { feedApi } from "@/lib/api/feed-api";
import type { FeedAutomationSettingApiResponse } from "@/lib/api/feed-api";
import { leadsApi } from "@/lib/api/leads-api";
import { engagementApi, engagementKeys } from "@/lib/api/engagement-api";
import {
  copyFields,
  defaultForm,
  describeStrip,
  formFromSettings,
  formToPayload,
  formsEqual,
  ruleSentence,
  summarizeHours,
  type CopyGroup,
  type FeedForm,
} from "@/lib/engagement";
import type { LeadSheet } from "@plutomis/shared-types";
import type { LeadSheetType } from "@plutomis/shared-constants";
import { AccountAvatar } from "@/components/engagement/AccountAvatar";
import { StatusStrip } from "@/components/engagement/StatusStrip";
import { EngagementActivity } from "@/components/engagement/EngagementActivity";
import { EngagementSettings } from "@/components/engagement/EngagementSettings";
import { AllAccountsOverview, type OverviewAccount } from "@/components/engagement/AllAccountsOverview";
import { sharedKeywordsKey } from "@/components/keywords/SharedKeywordsCard";
import { getSharedKeywords } from "@/lib/api/content-automation-api";

interface FeedAccount {
  id: string;
  name: string;
  headline: string;
  picture: string | null;
}

/** The API clients answer { data, error }; a query needs a throw. */
function unwrap<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return (res.data ?? ([] as unknown)) as T;
}

type TabKey = "activity" | "settings" | "accounts";
/** From this many accounts the overview is the first screen (a select is no longer a good way to find one). */
const OVERVIEW_FIRST_AT = 7;

export default function FeedAutomationPage() {
  const { workspaceId, isLoading: workspaceLoading } = useWorkspace();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();

  const accountsQ = useQuery({
    queryKey: ["engagement", workspaceId, "accounts"],
    queryFn: async () => unwrap(await accountsApi.listLinkedInAccounts({ workspace_id: workspaceId! }), "LinkedIn accounts") as any[],
    enabled: !!workspaceId,
  });
  const settingsQ = useQuery({
    queryKey: ["engagement", workspaceId, "settings"],
    queryFn: async () => unwrap(await feedApi.listSettings(workspaceId!), "Engagement settings") as FeedAutomationSettingApiResponse[],
    enabled: !!workspaceId,
  });
  const sheetsQ = useQuery({
    queryKey: ["engagement", workspaceId, "sheets"],
    queryFn: async () => unwrap(await leadsApi.listLeadSheets(workspaceId!), "Lead sheets") as LeadSheet[],
    enabled: !!workspaceId,
  });
  // the ONE keyword list (shared with Trends); only read here, to word the rule. It is edited in the Keywords card of the Settings tab.
  const keywordsQ = useQuery({
    queryKey: sharedKeywordsKey(workspaceId),
    queryFn: () => getSharedKeywords(workspaceId!),
    enabled: !!workspaceId,
  });
  const sharedKeywords = keywordsQ.data?.keywords ?? [];
  const statusQ = useQuery({
    queryKey: engagementKeys.status(workspaceId),
    queryFn: ({ signal }) => engagementApi.status(signal),
    enabled: !!workspaceId,
    refetchInterval: 60_000,
  });

  const accounts: FeedAccount[] = useMemo(
    () =>
      (accountsQ.data ?? []).map((a: any) => ({
        id: a.id,
        name: a.account_name || a.name || a.linkedinEmail || a.email || "LinkedIn account",
        headline: a.headline || "",
        picture: a.profilePicture || a.profile_picture_url || null,
      })),
    [accountsQ.data],
  );
  const settingsByAccount = useMemo(() => {
    const m = new Map<string, FeedAutomationSettingApiResponse>();
    for (const s of settingsQ.data ?? []) if (s.linkedin_account_id) m.set(s.linkedin_account_id, s);
    return m;
  }, [settingsQ.data]);
  const statusBySettings = useMemo(() => new Map((statusQ.data ?? []).map((s) => [s.settings_id, s])), [statusQ.data]);

  // ── Drafts: the form of every account as edited, next to the form as saved ──
  const [drafts, setDrafts] = useState<Record<string, FeedForm>>({});
  const [saved, setSaved] = useState<Record<string, FeedForm>>({});
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(() => {
    if (!accountsQ.data || !settingsQ.data) return;
    const nextSaved: Record<string, FeedForm> = {};
    for (const a of accounts) nextSaved[a.id] = formFromSettings(settingsByAccount.get(a.id));
    setDrafts((prev) => {
      const next = { ...prev };
      for (const a of accounts) {
        // an account with unsaved edits keeps them; every other account follows the server
        if (!next[a.id] || formsEqual(next[a.id], savedRef.current[a.id])) next[a.id] = nextSaved[a.id];
      }
      return next;
    });
    setSaved(nextSaved);
  }, [accountsQ.data, settingsQ.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirtyIds = accounts.filter((a) => drafts[a.id] && saved[a.id] && !formsEqual(drafts[a.id], saved[a.id])).map((a) => a.id);
  useEffect(() => {
    if (dirtyIds.length === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirtyIds.length]);

  // ── Which account and tab (kept in the URL) ──
  const accountParam = params.get("account");
  const selected = accounts.find((a) => a.id === accountParam) ?? accounts[0] ?? null;
  const settingsRow = selected ? settingsByAccount.get(selected.id) ?? null : null;
  const settingsId = settingsRow ? settingsRow.id || settingsRow.$id : null;
  const configured = !!settingsId;
  const status = settingsId ? statusBySettings.get(settingsId) ?? null : null;
  const form = selected ? drafts[selected.id] ?? defaultForm() : defaultForm();
  const isDirty = !!selected && dirtyIds.includes(selected.id);
  // The lead sheet of this account was deleted: its id is not sent (the server would answer 404 "Lead sheet not found" on every
  // save and on Turn on) and the Settings tab says so, so the person picks another sheet or none.
  const sheetGone = isDeadReference(form.lead_sheet_id, (sheetsQ.data ?? []).map((s) => s.id), sheetsQ.isSuccess);
  const tabParam = params.get("tab");
  const defaultTab: TabKey = accounts.length >= OVERVIEW_FIRST_AT && !accountParam ? "accounts" : configured ? "activity" : "settings";
  const tab: TabKey = tabParam === "activity" || tabParam === "settings" || (tabParam === "accounts" && accounts.length > 1) ? (tabParam as TabKey) : defaultTab;
  const setView = (patch: { account?: string; tab?: TabKey }) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (patch.account) next.set("account", patch.account);
        if (patch.tab) next.set("tab", patch.tab);
        return next;
      },
      { replace: true },
    );

  const updateForm = (patch: Partial<FeedForm>) => {
    if (!selected) return;
    setDrafts((d) => ({ ...d, [selected.id]: { ...(d[selected.id] ?? defaultForm()), ...patch } }));
  };

  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmOn, setConfirmOn] = useState(false);
  const [creatingSheet, setCreatingSheet] = useState(false);

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["engagement", workspaceId] });
  }, [qc, workspaceId]);

  // Saves the selected account's draft. `activate` undefined leaves is_active alone (an existing row) or creates the row paused.
  const saveSelected = async (activate?: boolean): Promise<boolean> => {
    if (!selected || !workspaceId) return false;
    setSaving(true);
    try {
      const body = { ...formToPayload(form, { savedSheetId: saved[selected.id]?.lead_sheet_id, sheetGone }), ...(activate !== undefined ? { is_active: activate } : {}) };
      const { error } = settingsId
        ? await feedApi.updateSettings(settingsId, { workspace_id: workspaceId, ...body })
        : await feedApi.createSettings({ workspace_id: workspaceId, linkedin_account_id: selected.id, is_active: activate ?? false, ...body });
      if (error) {
        toast.error("Could not save the settings", { description: error.message });
        return false;
      }
      setSaved((s) => ({ ...s, [selected.id]: form }));
      refresh();
      return true;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (await saveSelected()) toast.success("Settings saved");
  };

  const handleDiscard = () => {
    if (selected && saved[selected.id]) setDrafts((d) => ({ ...d, [selected.id]: saved[selected.id] }));
  };

  // Pause is one click, applies at once and needs no confirm. It does not save the rest of the form.
  const handlePause = async () => {
    if (!settingsId || !workspaceId) return;
    setBusy(true);
    const { error } = await feedApi.updateSettings(settingsId, { workspace_id: workspaceId, is_active: false });
    setBusy(false);
    if (error) {
      toast.error("Could not pause", { description: error.message });
      return;
    }
    toast.success("Paused. No more comments will post.");
    refresh();
  };

  // Turning on states the rule in one sentence first (a confirmation of the rule, not of each comment).
  const handleConfirmOn = async () => {
    setBusy(true);
    const ok = await saveSelected(true);
    setBusy(false);
    // throwing keeps the confirm dialog open; saveSelected has already said why
    if (!ok) throw new Error("not saved");
    toast.success("Auto comments are on", { description: "Comments post to LinkedIn automatically. You can pause any time." });
    setView({ tab: "activity" });
  };

  const handleCreateLeadSheet = async () => {
    if (!selected || !workspaceId) return;
    const name = `Feed Automation Leads - ${new Date().toISOString().split("T")[0]}`;
    const existing = (sheetsQ.data ?? []).find((s) => s.name === name);
    if (existing) {
      updateForm({ lead_sheet_id: existing.id });
      toast.success("Using today's existing lead sheet");
      return;
    }
    setCreatingSheet(true);
    try {
      const { data, error } = await leadsApi.createLeadSheet({
        name,
        linkedin_account_id: selected.id,
        linkedin_account_ids: [selected.id],
        source_type: "feed_automation",
        type: "feed_automation" as LeadSheetType,
        source_post_id: null,
        lead_count: 0,
        import_status: "idle",
        workspace_id: workspaceId,
      } as any);
      if (error) {
        toast.error("Failed to create lead sheet: " + error.message);
        return;
      }
      if (data) {
        updateForm({ lead_sheet_id: (data as LeadSheet).id });
        qc.invalidateQueries({ queryKey: ["engagement", workspaceId, "sheets"] });
        toast.success("Lead sheet created");
      }
    } finally {
      setCreatingSheet(false);
    }
  };

  // ── All accounts: bulk pause and copy settings (existing routes, one request per account) ──
  const overviewAccounts: OverviewAccount[] = accounts.map((a) => {
    const row = settingsByAccount.get(a.id) ?? null;
    const sid = row ? row.id || row.$id : null;
    return { id: a.id, name: a.name, headline: a.headline, picture: a.picture, settingsId: sid, form: saved[a.id] ?? formFromSettings(row), status: sid ? statusBySettings.get(sid) ?? null : null };
  });

  const bulkPause = async (list: OverviewAccount[]) => {
    if (!workspaceId) return;
    let ok = 0;
    for (const a of list) {
      if (!a.settingsId) continue;
      const { error } = await feedApi.updateSettings(a.settingsId, { workspace_id: workspaceId, is_active: false });
      if (error) toast.error(`Could not pause ${a.name}`, { description: error.message });
      else ok += 1;
    }
    if (ok > 0) toast.success(`Paused ${ok} ${ok === 1 ? "account" : "accounts"}. No more comments will post from them.`);
    refresh();
  };

  const copySettings = async (sourceId: string, targetIds: string[], groups: CopyGroup[]) => {
    if (!workspaceId) return;
    const source = saved[sourceId];
    if (!source) return;
    const fields = copyFields(source, groups);
    // a deleted sheet is not copied to other accounts (it would fail on each of them)
    if (groups.includes("lead_sheet") && isDeadReference(source.lead_sheet_id, (sheetsQ.data ?? []).map((s) => s.id), sheetsQ.isSuccess)) {
      delete fields.lead_sheet_id;
      toast.error("The lead sheet was not copied", { description: "The lead sheet of this account was deleted. Choose another one in its settings first." });
    }
    let ok = 0;
    for (const id of targetIds) {
      const row = settingsByAccount.get(id);
      const name = accounts.find((a) => a.id === id)?.name ?? "account";
      const { error } = row
        ? await feedApi.updateSettings(row.id || row.$id, { workspace_id: workspaceId, ...(fields as any) })
        : await feedApi.createSettings({ workspace_id: workspaceId, linkedin_account_id: id, is_active: false, ...formToPayload(defaultForm()), ...(fields as any) });
      if (error) toast.error(`Could not copy to ${name}`, { description: error.message });
      else ok += 1;
    }
    if (ok > 0) {
      setDrafts((d) => {
        const n = { ...d };
        for (const id of targetIds) delete n[id];
        return n;
      });
      toast.success(`Copied settings to ${ok} ${ok === 1 ? "account" : "accounts"}`, { description: "Nothing was turned on or off." });
    }
    refresh();
  };

  // ── Render ──
  // Until the workspace is known the queries are not even started (neither is "loading" yet): that moment must not read as "no account".
  const loading = workspaceLoading || !workspaceId || accountsQ.isPending || settingsQ.isPending;
  const loadError = accountsQ.error || settingsQ.error;
  const view = describeStrip({ status, hoursText: summarizeHours(form.working_hours), timezone: form.schedule_timezone });

  const accountPicker =
    selected && accounts.length === 1 ? (
      <div className="flex items-center gap-2.5">
        <AccountAvatar name={selected.name} picture={selected.picture} className="size-8" />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{selected.name}</p>
          {selected.headline && <p className="max-w-[16rem] truncate text-xs text-muted-foreground">{selected.headline}</p>}
        </div>
      </div>
    ) : selected && accounts.length > 1 ? (
      <Select value={selected.id} onValueChange={(id) => setView({ account: id, tab: tab === "accounts" ? "activity" : undefined })}>
        <SelectTrigger className="w-full sm:w-[280px]" aria-label="LinkedIn account">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {accounts.map((a) => {
            const row = settingsByAccount.get(a.id);
            const st = row ? statusBySettings.get(row.id || row.$id) : null;
            return (
              <SelectItem key={a.id} value={a.id}>
                <span className="flex items-center gap-2">
                  <AccountAvatar name={a.name} picture={a.picture} className="size-6" />
                  <span className="truncate">{a.name}</span>
                  {st && <span className="text-xs tabular-nums text-muted-foreground">{st.comments_today}/{st.daily_limit}</span>}
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    ) : null;

  const tabLink = (t: TabKey) => {
    const sp = new URLSearchParams(params);
    sp.set("tab", t);
    if (selected && !sp.get("account")) sp.set("account", selected.id);
    return `?${sp.toString()}`;
  };

  return (
    <div className="px-4 py-6 sm:px-6">
      <PageContainer width="default" className="gap-5">
        <PageHeader title="Auto comments" description="Like and comment on your LinkedIn feed automatically." actions={accountPicker} />

        {loadError ? (
          <EmptyState
            variant="error"
            title="We could not load your auto comment settings"
            description="Your automation is unaffected."
            action={{ label: "Retry", onClick: () => { accountsQ.refetch(); settingsQ.refetch(); } }}
          />
        ) : loading ? (
          <div className="space-y-4" aria-busy="true" aria-label="Loading engagement">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-10 w-64" />
            <Skeleton className="h-64 w-full" />
          </div>
        ) : !selected ? (
          <EmptyState icon={Radio} title="No LinkedIn account connected" description="Connect a LinkedIn account to like and comment on your feed automatically." action={{ label: "Connect LinkedIn account", href: "/accounts" }} />
        ) : (
          <>
            {tab !== "accounts" && (
              <StatusStrip
                view={view}
                status={status}
                hoursText={summarizeHours(form.working_hours)}
                isActive={!!status?.is_active}
                configured={configured}
                busy={busy}
                onPause={handlePause}
                onTurnOn={() => setConfirmOn(true)}
                onOpenSettings={() => setView({ tab: "settings" })}
              />
            )}

            <RouteTabs
              label="Engagement sections"
              tabs={[
                { label: "Activity", to: tabLink("activity"), active: tab === "activity" },
                { label: "Settings", to: tabLink("settings"), active: tab === "settings" },
                ...(accounts.length > 1 ? [{ label: "All accounts", to: tabLink("accounts"), active: tab === "accounts" }] : []),
              ]}
            />

            {tab === "activity" && <EngagementActivity settingsId={settingsId} status={status} configured={configured} onOpenSettings={() => setView({ tab: "settings" })} />}

            {tab === "settings" && (
              <EngagementSettings
                form={form}
                onChange={updateForm}
                leadSheets={sheetsQ.data ?? []}
                sheetGone={sheetGone}
                onCreateSheet={handleCreateLeadSheet}
                creatingSheet={creatingSheet}
                commentsToday={status?.comments_today ?? null}
                budgetRemaining={status?.budget_remaining ?? null}
              />
            )}

            {tab === "accounts" && <AllAccountsOverview accounts={overviewAccounts} onOpen={(id) => setView({ account: id, tab: "activity" })} onPause={bulkPause} onCopy={copySettings} />}

            {/* Sticky bar of the Settings tab: the rule and Turn on for an account not set up, the SaveBar for edits */}
            {tab === "settings" && !configured && (
              <PinnedBar>
              <div role="region" aria-label="Turn on engagement" className="rounded-lg border bg-card px-4 py-3 shadow-md">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">{ruleSentence(form, sharedKeywords)}</p>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button variant="outline" onClick={() => saveSelected().then((ok) => ok && toast.success("Settings saved. Engagement is paused until you turn it on."))} disabled={saving || busy}>
                      Save without turning on
                    </Button>
                    <Button onClick={() => setConfirmOn(true)} disabled={saving || busy}>
                      {saving ? <Loader2 className="size-4 animate-spin" /> : null} Turn on engagement
                    </Button>
                  </div>
                </div>
              </div>
              </PinnedBar>
            )}
            <PinnedBar show={tab === "settings" && configured && isDirty}>
              <SaveBar dirty={isDirty} saving={saving} onSave={handleSave} onDiscard={handleDiscard} />
            </PinnedBar>
          </>
        )}
      </PageContainer>

      <ConfirmDialog open={confirmOn} onOpenChange={setConfirmOn} title="Turn on engagement?" description={ruleSentence(form, sharedKeywords)} confirmLabel="Turn on" onConfirm={handleConfirmOn} />
    </div>
  );
}
