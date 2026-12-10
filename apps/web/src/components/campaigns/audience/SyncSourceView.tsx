import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { SourcePanel } from "../targeting/SourcePanel";
import { ImportProgress } from "../targeting/ImportProgress";

export interface SyncSheet {
  import_status?: string | null;
  import_progress?: number | null;
  import_last_error?: string | null;
  updated_at?: string | null;
  $updatedAt?: string | null;
  lead_count?: number | null;
}

/**
 * The screen of a source with no filters (existing connections, sent requests, incoming invitations): one `SourcePanel` filled
 * from the lead sheet record. It only draws; the tab that renders it owns the API call, the polling and the toasts.
 */
export function SyncSourceView({
  title,
  description,
  sheet,
  selectedAccountName,
  accountSlot,
  countLabel,
  statusPrefix,
  actionLabel,
  actionBusyLabel,
  ActionIcon,
  busy,
  disabled,
  onAction,
  note,
}: {
  title: string;
  description: ReactNode;
  sheet: SyncSheet;
  selectedAccountName?: string | null;
  /** Replaces the read-only account line (existing connections lets the person pick). */
  accountSlot?: ReactNode;
  /** "Connections in this list". */
  countLabel: string;
  /** "Last imported" or "Last synced". */
  statusPrefix: string;
  actionLabel: string;
  actionBusyLabel: string;
  ActionIcon: LucideIcon;
  busy: boolean;
  disabled: boolean;
  onAction: () => void;
  note?: ReactNode;
}) {
  const last = sheet.updated_at || sheet.$updatedAt;
  const inProgress = sheet.import_status === "in_progress";
  return (
    <SourcePanel
      title={title}
      description={description}
      account={
        accountSlot ??
        (selectedAccountName ? (
          <div className="space-y-1">
            <p className="text-sm font-medium">LinkedIn account</p>
            <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm">{selectedAccountName}</p>
          </div>
        ) : null)
      }
      status={sheet.import_status}
      statusText={`${statusPrefix}: ${last ? new Date(last).toLocaleString() : "Never"}`}
      stats={[{ label: countLabel, value: (sheet.lead_count ?? 0).toLocaleString("en-US") }]}
      actionLabel={actionLabel}
      actionBusyLabel={actionBusyLabel}
      ActionIcon={ActionIcon}
      busy={busy}
      disabled={disabled}
      disabledReason={!busy ? "A LinkedIn account has to be linked to this list first." : null}
      onAction={onAction}
      error={sheet.import_last_error}
      note={note}
    >
      {inProgress && <ImportProgress state="in_progress" percent={sheet.import_progress ?? null} imported={sheet.lead_count ?? null} />}
    </SourcePanel>
  );
}
