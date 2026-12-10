"use client";

import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { LayoutGrid, Link2, Linkedin, List, Loader2, Lock, Mail, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, PageContainer, PageHeader, SegmentedFilter } from "@/components/ds";
import { GuideLink } from "@/components/guides";
import { usePersistedState } from "@/hooks/useBreakpoint";
import { toast } from "sonner";
import { accountsApi } from "@/lib/api/accounts-api";
import { ConnectEmailDialog } from "./ConnectEmailDialog";
import { ConnectInviteDialog } from "./ConnectInviteDialog";
import { ConnectInvitesSection } from "./ConnectInvitesSection";
import { AccountCard } from "./AccountCard";
import { AccountsList } from "./AccountsList";
import { AccountsSkeleton } from "./AccountsSkeleton";
import { AccountSettingsModal } from "./AccountSettingsModal";
import { ConfirmPrompt } from "./ConfirmPrompt";
import { MoveAccountDialog } from "./MoveAccountDialog";
import { ConnectBlockedNotice } from "./ConnectBlockedNotice";
import { useConnectBlock } from "./use-connect-block";
import { EmailSettingsModal } from "./EmailSettingsModal";
import { EmptyAccounts } from "./EmptyAccounts";
import { NeedsYouStrip } from "./NeedsYouStrip";
import { SubscriptionBanner } from "./SubscriptionBanner";
import { emailView, linkedInView, type AccountView } from "./account-view";
import { deriveProblems, problemCount, summaryLine, TABLE_VIEW_THRESHOLD } from "./accounts-model";
import { useAccountsData } from "./use-accounts-data";
import type { EmailRow, LinkedInRow, Problem } from "./types";
import type { AccountActions } from "./AccountParts";

type Tab = "linkedin" | "email";
type ViewMode = "cards" | "list";

/**
 * The Accounts page: LinkedIn and email on one switch (`?tab=linkedin|email`), what needs a person first, then the accounts as
 * cards (or a compact list when there are many). All data and calls live in useAccountsData; this file only arranges them.
 */
export function AccountsPage() {
  const data = useAccountsData();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const connectBlock = useConnectBlock(params.get("connect") === "1");
  const tab: Tab = params.get("tab") === "email" ? "email" : "linkedin";
  const setTab = (t: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("tab", t);
        return next;
      },
      { replace: true },
    );

  const [viewMode, setViewMode] = usePersistedState<ViewMode>("accounts.view", "cards");
  const [liSettings, setLiSettings] = useState<LinkedInRow | null>(null);
  const [emSettings, setEmSettings] = useState<EmailRow | null>(null);
  const [showConnectEmail, setShowConnectEmail] = useState(false);
  // "Send connect link": someone without an account connects their LinkedIn here from a link. invitesTick reloads the list after a new link.
  const [showInvite, setShowInvite] = useState(false);
  const [invitesTick, setInvitesTick] = useState(0);
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ provider: Tab; key: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [moveTarget, setMoveTarget] = useState<{ id: string; name: string } | null>(null);
  // what the account being disconnected is attached to (counts), so the person knows what stays pointed at it
  const [usage, setUsage] = useState<{ campaigns: number; active_campaigns: number; lists: number; leads: number } | null>(null);
  useEffect(() => {
    setUsage(null);
    if (!deleteTarget || deleteTarget.provider !== "linkedin") return;
    let live = true;
    void accountsApi.getLinkedInAccountUsage(deleteTarget.key).then(({ data: d }) => { if (live && d) setUsage(d); });
    return () => { live = false; };
  }, [deleteTarget]);

  const problems = useMemo(() => deriveProblems(data.linkedin, data.email), [data.linkedin, data.email]);
  const liViews = useMemo(() => data.linkedin.map(linkedInView), [data.linkedin]);
  const emViews = useMemo(() => data.email.map(emailView), [data.email]);
  const views = tab === "linkedin" ? liViews : emViews;
  const error = data.errors[tab];
  const showTable = views.length > TABLE_VIEW_THRESHOLD && viewMode === "list";

  /* ─── actions: each runs only from a click on its own control ─── */

  const onConnect = () => {
    if (tab === "email") {
      if (!data.workspaceId) {
        toast.error("No workspace selected. Please select a workspace first.");
        return;
      }
      setShowConnectEmail(true);
    } else {
      void data.connectLinkedIn();
    }
  };

  const actions: AccountActions = {
    onSettings: (v: AccountView) => {
      if (v.provider === "linkedin") setLiSettings(data.linkedin.find((a) => a.id === v.id) ?? null);
      else setEmSettings(data.email.find((a) => a.id === v.id) ?? null);
    },
    onRefresh: (v) => void (v.provider === "linkedin" ? data.refreshLinkedIn(v.apiKey) : data.refreshEmail(v.id)),
    onReconnect: (v) => void data.reconnectLinkedIn(v.id),
    onMove: (v) => setMoveTarget({ id: v.id, name: v.name }),
    onDelete: (v) => setDeleteTarget({ provider: v.provider, key: v.apiKey, name: v.provider === "email" ? v.subtitle || v.name : v.name }),
  };

  const fix = async (p: Problem) => {
    if (p.action === "reconnect") {
      setFixingId(p.accountId);
      await data.reconnectLinkedIn(p.accountId);
      setFixingId(null);
    } else {
      await data.refreshEmail(p.accountId);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    if (deleteTarget.provider === "linkedin") await data.deleteLinkedIn(deleteTarget.key);
    else await data.deleteEmail(deleteTarget.key);
    setDeleting(false);
    setDeleteTarget(null);
  };

  // Named seats decide when they are known: no seat, no connecting (LinkedIn or email); a seat holder is held to the seat's limit for
  // each kind. When they are not known (an older server) the person's own subscription decides, exactly as before.
  const mine = data.mySeat;
  const orgKnown = mine.known;
  const blockedReason = !orgKnown ? null : tab === "linkedin" ? mine.linkedinBlocked : mine.emailBlocked;
  const canConnect = orgKnown ? blockedReason === null : data.hasActiveSubscription;
  const blockedLabel = !orgKnown ? "Upgrade to connect" : !mine.hasSeat ? "No seat yet" : tab === "linkedin" ? "LinkedIn seat limit reached" : "Email seat limit reached";
  const connectLabel = data.isConnecting ? "Connecting" : !canConnect ? blockedLabel : tab === "linkedin" ? "Connect LinkedIn" : "Connect email";
  const refreshingKey = tab === "linkedin" ? data.refreshingId : data.emailRefreshingId;

  return (
    <PageContainer width="wide" className="gap-5">
      {connectBlock.blocked && <ConnectBlockedNotice code={connectBlock.code} onDismiss={connectBlock.dismiss} />}
      {data.profileFailed && !orgKnown && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-bg px-4 py-3 text-sm text-danger-fg">
          <span>We could not load your subscription, so seats and billing cannot be shown right now. Your accounts are not affected.</span>
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            Retry
          </Button>
        </div>
      )}
      {!data.isLoading && orgKnown && !mine.hasSeat && (
        <SubscriptionBanner
          isTrial={false}
          daysRemaining={null}
          title="You do not have a seat"
          message={`${(mine.noSeat ?? "").replace(/^You do not have a seat\.\s*/, "")} A seat lets you connect 1 LinkedIn account and 1 email account.`.trim()}
          actionLabel={mine.action?.kind === "buy" || mine.action?.kind === "assign" ? mine.action.label : null}
          onActivate={() => navigate(mine.action?.kind === "assign" ? "/members-settings" : "/billing")}
        />
      )}
      {!data.isLoading && orgKnown && mine.hasSeat && blockedReason && (
        <SubscriptionBanner isTrial={false} daysRemaining={null} title={tab === "linkedin" ? "LinkedIn account limit reached" : "Email account limit reached"} message={blockedReason} actionLabel={null} onActivate={() => undefined} />
      )}

      <PageHeader
        title="Accounts"
        description={data.isLoading ? "Loading your accounts" : data.errors.linkedin || data.errors.email ? "Some of your accounts could not be loaded. Nothing has changed; try again below." : summaryLine(data.linkedin, data.email)}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <GuideLink slug={tab === "linkedin" ? "connect-linkedin" : "connect-email"} />
            {tab === "linkedin" && (
              <Button variant="outline" onClick={() => setShowInvite(true)} disabled={data.isLoading || !data.workspaceId}>
                <Link2 className="size-4" />
                Send connect link
              </Button>
            )}
            <Button onClick={onConnect} disabled={data.isConnecting || !canConnect || data.isLoading} data-tour="accounts-connect">
              {data.isConnecting ? <Loader2 className="size-4 animate-spin" /> : !canConnect ? <Lock className="size-4" /> : <Plus className="size-4" />}
              {connectLabel}
            </Button>
          </div>
        }
      />

      <NeedsYouStrip problems={problems} busyId={fixingId ?? data.emailRefreshingId} onFix={(p) => void fix(p)} />

      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <SegmentedFilter
          label="Account type"
          value={tab}
          onChange={setTab}
          options={[
            {
              value: "linkedin",
              label: (
                <>
                  <Linkedin aria-hidden className="size-4" />
                  LinkedIn
                  {problemCount(problems, "linkedin") > 0 && <span className="size-1.5 rounded-full bg-warning" role="img" aria-label="needs you" />}
                </>
              ),
              count: data.isLoading ? undefined : data.linkedin.length,
            },
            {
              value: "email",
              label: (
                <>
                  <Mail aria-hidden className="size-4" />
                  Email
                  {problemCount(problems, "email") > 0 && <span className="size-1.5 rounded-full bg-warning" role="img" aria-label="needs you" />}
                </>
              ),
              count: data.isLoading ? undefined : data.email.length,
            },
          ]}
        />
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          
          {views.length > TABLE_VIEW_THRESHOLD && (
            <SegmentedFilter
              label="Layout"
              value={viewMode}
              onChange={(v) => setViewMode(v as ViewMode)}
              className="hidden sm:inline-flex"
              options={[
                { value: "cards", label: <><LayoutGrid aria-hidden className="size-4" />Cards</> },
                { value: "list", label: <><List aria-hidden className="size-4" />List</> },
              ]}
            />
          )}
        </div>
      </div>

      {data.isLoading ? (
        <AccountsSkeleton />
      ) : error ? (
        <EmptyState variant="error" title={`We could not load your ${tab === "linkedin" ? "LinkedIn" : "email"} accounts`} description={error} action={{ label: "Try again", onClick: data.retry }} />
      ) : views.length === 0 ? (
        <EmptyAccounts provider={tab} onConnect={onConnect} connecting={data.isConnecting} canConnect={canConnect} blockedLabel={blockedLabel} />
      ) : showTable ? (
        <div data-tour="accounts-list">
          <AccountsList views={views} actions={actions} refreshingKey={refreshingKey} label={tab === "linkedin" ? "LinkedIn accounts" : "Email accounts"} />
        </div>
      ) : (
        <ul data-tour="accounts-list" aria-label={tab === "linkedin" ? "LinkedIn accounts" : "Email accounts"} className="grid items-stretch gap-4 md:grid-cols-2 xl:grid-cols-3">
          {views.map((v) => (
            <li key={`${v.provider}-${v.id}`} className="flex min-w-0">
              <AccountCard view={v} actions={actions} refreshing={refreshingKey === v.apiKey} />
            </li>
          ))}
        </ul>
      )}

      {tab === "linkedin" && !data.isLoading && <ConnectInvitesSection workspaceId={data.workspaceId} reloadKey={invitesTick} />}

      {liSettings && (
        <AccountSettingsModal
          key={liSettings.id}
          account={liSettings}
          onClose={() => setLiSettings(null)}
          onSaved={data.applySavedLinkedIn}
          onReconnect={(a) => void data.reconnectLinkedIn(a.id)}
          onRefresh={(a) => void data.refreshLinkedIn(a.account_id || a.id)}
          onDisconnect={(a) => setDeleteTarget({ provider: "linkedin", key: a.account_id || a.id, name: a.account_name })}
          refreshing={data.refreshingId === (liSettings.account_id || liSettings.id)}
        />
      )}
      {emSettings && (
        <EmailSettingsModal
          key={emSettings.id}
          account={emSettings}
          onClose={() => setEmSettings(null)}
          onSaved={data.applySavedEmail}
          onCheck={(a) => void data.refreshEmail(a.id)}
          onDisconnect={(a) => setDeleteTarget({ provider: "email", key: a.id, name: a.email_address || a.name })}
          checking={data.emailRefreshingId === emSettings.id}
        />
      )}

      <ConnectEmailDialog
        open={showConnectEmail}
        onOpenChange={setShowConnectEmail}
        onConnected={() => {
          toast.success("Email account connected");
          void data.loadEmail();
        }}
      />

      <ConnectInviteDialog open={showInvite} onOpenChange={setShowInvite} workspaceId={data.workspaceId} onCreated={() => setInvitesTick((n) => n + 1)} />

      <MoveAccountDialog account={moveTarget} fromWorkspaceId={data.workspaceId} onClose={() => setMoveTarget(null)} onMoved={data.retry} />

      <ConfirmPrompt
        open={deleteTarget !== null}
        title={deleteTarget ? `Disconnect ${deleteTarget.name}?` : "Disconnect"}
        confirmLabel="Disconnect account"
        destructive
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      >
        {deleteTarget?.provider === "email" ? (
          <p>Plutomis stops sending from this mailbox and removes it from your workspace. Follow-up sequences that use it are skipped. This cannot be undone.</p>
        ) : (
          <>
            <p>Plutomis stops sending from this account and removes it from your workspace. Campaigns that send from it are paused.</p>
            {usage && (usage.campaigns > 0 || usage.lists > 0 || usage.leads > 0) && (
              <p className="mt-2">
                Attached to it: {usage.campaigns} {usage.campaigns === 1 ? "campaign" : "campaigns"}, {usage.lists} {usage.lists === 1 ? "list" : "lists"} and {usage.leads} {usage.leads === 1 ? "lead" : "leads"}.
                {" "}They stay as they are. Connecting this same LinkedIn profile again in this workspace brings them back to it. Connecting a different profile does not move anything.
              </p>
            )}
          </>
        )}
      </ConfirmPrompt>
    </PageContainer>
  );
}
