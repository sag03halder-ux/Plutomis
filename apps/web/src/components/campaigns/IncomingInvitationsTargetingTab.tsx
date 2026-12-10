"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { SyncSourceView } from "./audience/SyncSourceView";
import { leadsApi } from "@/lib/api/leads-api";
import { toast } from "sonner";

interface IncomingInvitationsTargetingTabProps {
  leadSheetId: string;
  leadSheet: {
    id: string;
    name?: string;
    import_status?: string | null;
    import_progress?: number | null;
    import_last_error?: string | null;
    updated_at?: string | null;
    $updatedAt?: string | null;
    lead_count?: number | null;
  };
  selectedAccount?: {
    id: string;
    account_id?: string;
    name?: string;
  } | null;
  onLeadsImported?: () => void;
  onLeadSheetUpdate?: (patch: Record<string, unknown>) => void;
  workspaceId?: string;
}

export default function IncomingInvitationsTargetingTab({
  leadSheetId,
  leadSheet,
  selectedAccount,
  onLeadsImported,
  onLeadSheetUpdate,
  workspaceId,
}: IncomingInvitationsTargetingTabProps) {
  const [isSyncing, setIsSyncing] = useState(false);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    };
  }, []);

  useEffect(() => {
    if (!leadSheetId) return;

    if (leadSheet.import_status === "in_progress") {
      const interval = setInterval(async () => {
        if (!isMountedRef.current) return;
        try {
          const { data } = await leadsApi.getLeadSheet(leadSheetId, workspaceId ?? "");
          if (!isMountedRef.current || !data) return;
          onLeadSheetUpdate?.({
            import_status: data.import_status,
            import_progress: data.import_progress,
            import_last_error: data.import_last_error,
            lead_count: data.lead_count,
          });
          if (data.import_status !== "in_progress") {
            clearInterval(interval);
            onLeadsImported?.();
          }
        } catch (e) {
          console.error("Polling error:", e);
        }
      }, 2000);
      return () => clearInterval(interval);
    }
  }, [leadSheet.import_status, leadSheetId, workspaceId]);

  const clearPoll = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  };

  const handleSyncNow = async () => {
    if (!selectedAccount || isSyncing) return;

    const accountId =
      (selectedAccount as any).account_id || selectedAccount.id;
    if (!accountId) {
      toast.error("No LinkedIn account selected");
      return;
    }

    setIsSyncing(true);
    clearPoll();

    onLeadSheetUpdate?.({ import_status: "in_progress", import_progress: 0 });

    try {
      const { data, error } = await leadsApi.importInvitations({
        lead_sheet_id: leadSheetId,
        account_id: accountId,
      });

      if (error) {
        toast.error("Sync failed", { description: error.message });
        onLeadSheetUpdate?.({
          import_status: "failed",
          import_last_error: error.message,
        });
        return;
      }

      const imported =
        (data as any)?.imported_count ??
        (data as any)?.imported ??
        0;
      const total =
        (data as any)?.total_lead_sheet_leads ??
        (data as any)?.lead_count ??
        0;

      toast.success(
        imported > 0
          ? `Synced ${imported} new invitation${imported !== 1 ? "s" : ""}`
          : "Sync completed",
        { description: `Lead sheet now has ${total} leads` }
      );

      onLeadSheetUpdate?.({
        import_status: "completed",
        import_progress: 100,
        lead_count: total,
      });
      onLeadsImported?.();
    } catch (e: any) {
      toast.error("Sync failed", { description: e?.message });
      onLeadSheetUpdate?.({
        import_status: "failed",
        import_last_error: e?.message || "Unknown error",
      });
    } finally {
      if (isMountedRef.current) setIsSyncing(false);
    }
  };

  const isInProgress = leadSheet.import_status === "in_progress";

  return (
    <SyncSourceView
      title="Incoming Invitations"
      description="This lead sheet automatically syncs received LinkedIn connection invitations every 6 hours. You can also sync manually right now."
      sheet={leadSheet}
      selectedAccountName={selectedAccount?.name}
      countLabel="Invitations in this list"
      statusPrefix="Last synced"
      actionLabel="Sync Now"
      actionBusyLabel="Syncing..."
      ActionIcon={RefreshCw}
      busy={isSyncing || isInProgress}
      disabled={isSyncing || !selectedAccount || isInProgress}
      onAction={handleSyncNow}
    />
  );
}
