"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { SyncSourceView } from "./audience/SyncSourceView";
import { leadsApi } from "@/lib/api/leads-api";
import { toast } from "sonner";

interface SentConnectionRequestsTargetingTabProps {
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

export default function SentConnectionRequestsTargetingTab({
  leadSheetId,
  leadSheet,
  selectedAccount,
  onLeadsImported,
  onLeadSheetUpdate,
  workspaceId,
}: SentConnectionRequestsTargetingTabProps) {
  const [isSyncing, setIsSyncing] = useState(false);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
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
            updated_at: (data as any).updated_at,
            $updatedAt: (data as any).$updatedAt,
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
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };

  const handleSyncSentRequests = async () => {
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
      const { data, error } = await leadsApi.syncSentRequests({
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
          ? `Synced ${imported} sent request${imported !== 1 ? "s" : ""}`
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
      title="Sent Connection Requests"
      description="Sync pending LinkedIn connection requests sent from this account."
      sheet={leadSheet}
      selectedAccountName={selectedAccount?.name}
      countLabel="Sent requests in this list"
      statusPrefix="Last synced"
      actionLabel="Sync Sent Requests"
      actionBusyLabel="Syncing..."
      ActionIcon={RefreshCw}
      busy={isSyncing || isInProgress}
      disabled={isSyncing || !selectedAccount || isInProgress}
      onAction={handleSyncSentRequests}
    />
  );
}
