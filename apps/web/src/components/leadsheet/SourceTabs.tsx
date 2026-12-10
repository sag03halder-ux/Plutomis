import { Download, RefreshCw, Rss } from "lucide-react";
import type { AccountLike as LinkedinAccount } from "./sheet-model";
import { AccountPicker, SourcePanel } from "@/components/campaigns/targeting";
import { ACCOUNT_LOCKED_TYPES } from "./sheet-model";

export interface SourceSheet {
  id: string;
  linkedin_account_id: string | null;
  import_status: string | null;
  import_last_error: string | null;
  updated_at: string | null;
  lead_count: number;
}

interface Common {
  sheet: SourceSheet;
  accounts: LinkedinAccount[];
  selectedAccount: LinkedinAccount | null;
  busy: boolean;
  onRun: () => void;
  onAccountChange: (id: string) => void;
}

const accountName = (a: LinkedinAccount) => a.name || a.linkedinEmail || "Unnamed Account";
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "Never");

function disabledWhy(selected: LinkedinAccount | null, status: string | null): string | null {
  if (!selected) return "Pick a LinkedIn account first.";
  if (status === "in_progress") return "A run is already in progress. It finishes on its own.";
  return null;
}

function picker(c: Common, locked: boolean) {
  return (
    <AccountPicker
      id="source-account"
      label="LinkedIn account"
      account={c.sheet.linkedin_account_id ? { id: c.sheet.linkedin_account_id } : null}
      accounts={c.accounts.map((a) => ({ id: a.id, name: accountName(a) }))}
      onChange={c.onAccountChange}
      locked={locked}
      help="The account this list reads from."
    />
  );
}

/** Incoming invitations: syncs the connection invitations the account has received (every 6 hours on its own, or now). */
export function IncomingInvitationsPanel(c: Common) {
  const why = disabledWhy(c.selectedAccount, c.sheet.import_status);
  return (
    <SourcePanel
      title="Incoming invitations"
      description="This list automatically syncs the connection invitations your account has received, every 6 hours."
      account={picker(c, ACCOUNT_LOCKED_TYPES.includes("incoming_invitations"))}
      status={c.sheet.import_status}
      statusText={`Last synced: ${when(c.sheet.updated_at)}`}
      stats={[{ label: "People in this list", value: c.sheet.lead_count.toLocaleString() }]}
      actionLabel="Sync now"
      actionBusyLabel="Syncing"
      ActionIcon={RefreshCw}
      busy={c.busy}
      disabled={!c.selectedAccount || c.sheet.import_status === "in_progress"}
      disabledReason={why}
      onAction={c.onRun}
      error={c.sheet.import_last_error}
    />
  );
}

/** Existing connections: one import of everyone the account is already connected to. The account can still be changed here. */
export function ExistingConnectionsPanel(c: Common) {
  const why = disabledWhy(c.selectedAccount, c.sheet.import_status);
  return (
    <SourcePanel
      title="Existing connections"
      description="Import everyone your account is already connected to into this list."
      account={picker(c, false)}
      status={c.sheet.import_status}
      statusText={`Last imported: ${when(c.sheet.updated_at)}`}
      stats={[{ label: "People in this list", value: c.sheet.lead_count.toLocaleString() }]}
      actionLabel="Import connections"
      actionBusyLabel="Importing"
      ActionIcon={Download}
      busy={c.busy}
      disabled={!c.selectedAccount || c.sheet.import_status === "in_progress"}
      disabledReason={why}
      onAction={c.onRun}
      error={c.sheet.import_last_error}
    />
  );
}

/** Feed automation: runs the account's feed automation now to capture people into this list. */
export function FeedAutomationPanel(c: Common) {
  const why = disabledWhy(c.selectedAccount, c.sheet.import_status);
  const n = c.sheet.lead_count ?? 0;
  return (
    <SourcePanel
      title="Feed automation"
      description="Run the feed automation for this account to capture fresh people into this list."
      account={picker(c, false)}
      status={c.sheet.import_status}
      statusText={`Last run: ${when(c.sheet.updated_at)}`}
      stats={[{ label: "People captured", value: `${n.toLocaleString()} ${n === 1 ? "person" : "people"} in this list` }]}
      actionLabel="Run feed automation now"
      actionBusyLabel="Running"
      ActionIcon={Rss}
      busy={c.busy}
      disabled={!c.selectedAccount || c.sheet.import_status === "in_progress"}
      disabledReason={why}
      onAction={c.onRun}
      error={c.sheet.import_last_error}
    />
  );
}

/** Sent connection requests: syncs the connection requests still waiting for an answer. */
export function SentRequestsPanel(c: Common) {
  const why = disabledWhy(c.selectedAccount, c.sheet.import_status);
  return (
    <SourcePanel
      title="Sent connection requests"
      description="Sync the connection requests sent from this account that are still waiting for an answer."
      account={picker(c, true)}
      status={c.sheet.import_status}
      statusText={`Last synced: ${when(c.sheet.updated_at)}`}
      stats={[{ label: "People in this list", value: c.sheet.lead_count.toLocaleString() }]}
      actionLabel="Sync sent requests"
      actionBusyLabel="Syncing"
      ActionIcon={RefreshCw}
      busy={c.busy}
      disabled={!c.selectedAccount || c.sheet.import_status === "in_progress"}
      disabledReason={why}
      onAction={c.onRun}
      error={c.sheet.import_last_error}
    />
  );
}
