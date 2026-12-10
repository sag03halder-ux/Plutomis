"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { AccountPicker } from "./targeting/AccountPicker";
import { SyncSourceView } from "./audience/SyncSourceView";
import { leadsApi } from "@/lib/api/leads-api";
import { toast } from "sonner";

interface ExistingConnectionsTargetingTabProps {
  leadSheetId: string;
  leadSheet: {
    id: string;
    name?: string;
    linkedin_account_id?: string | null;
    import_status?: string | null;
    import_progress?: number | null;
    import_last_error?: string | null;
    updated_at?: string | null;
    $updatedAt?: string | null;
    lead_count?: number | null;
  };
  accounts?: Array<{ id: string; name?: string; profile_picture_url?: string }>;
  selectedAccount?: {
    id: string;
    account_id?: string;
    name?: string;
  } | null;
  onLeadsImported?: () => void;
  onLeadSheetUpdate?: (patch: Record<string, unknown>) => void;
  onAccountChange?: (accountId: string) => void;
  workspaceId?: string;
}

export default function ExistingConnectionsTargetingTab({
  leadSheetId,
  leadSheet,
  accounts = [],
  selectedAccount,
  onLeadsImported,
  onLeadSheetUpdate,
  onAccountChange,
  workspaceId,
}: ExistingConnectionsTargetingTabProps) {
  const [isImporting, setIsImporting] = useState(false);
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

  const handleImportConnections = async () => {
    if (!selectedAccount || isImporting) return;

    const accountId =
      (selectedAccount as any).account_id || selectedAccount.id;
    if (!accountId) {
      toast.error("No LinkedIn account selected");
      return;
    }

    setIsImporting(true);
    clearPoll();

    onLeadSheetUpdate?.({ import_status: "in_progress", import_progress: 0 });

    try {
      const { data, error } = await leadsApi.importExistingConnections({
        lead_sheet_id: leadSheetId,
        account_id: accountId,
      });

      if (error) {
        toast.error("Import failed", { description: error.message });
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
          ? `Imported ${imported} connection${imported !== 1 ? "s" : ""}`
          : "Import completed",
        { description: `Lead sheet now has ${total} leads` }
      );

      onLeadSheetUpdate?.({
        import_status: "completed",
        import_progress: 100,
        lead_count: total,
      });
      onLeadsImported?.();
    } catch (e: any) {
      toast.error("Import failed", { description: e?.message });
      onLeadSheetUpdate?.({
        import_status: "failed",
        import_last_error: e?.message || "Unknown error",
      });
    } finally {
      if (isMountedRef.current) setIsImporting(false);
    }
  };

  const isInProgress = leadSheet.import_status === "in_progress";
  const currentAccountId =
    leadSheet.linkedin_account_id ||
    (selectedAccount as any)?.account_id ||
    selectedAccount?.id ||
    "";

  return (
    <SyncSourceView
      title="Existing Connections"
      description="Import all your existing LinkedIn connections to this lead sheet."
      sheet={leadSheet}
      accountSlot={
        <AccountPicker
          id="existing-connections-account"
          label="Select LinkedIn Account"
          help="Your connections are imported from this account."
          pickHint="Pick an account to import from."
          account={currentAccountId ? { id: currentAccountId } : null}
          accounts={accounts}
          onChange={(value) => onAccountChange?.(value)}
        />
      }
      countLabel="Connections in this list"
      statusPrefix="Last imported"
      actionLabel="Import Connections"
      actionBusyLabel="Importing..."
      ActionIcon={Download}
      busy={isImporting || isInProgress}
      disabled={isImporting || !selectedAccount || isInProgress}
      onAction={handleImportConnections}
    />
  );
}
