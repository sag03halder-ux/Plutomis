"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionCard, StatusBadge } from "@/components/ds";
import { accountsApi, type ConnectInvite } from "@/lib/api/accounts-api";
import { canRevoke, effectiveStatus, formatInviteDate, INVITE_STATUS, inviteDetail } from "./connect-invite-model";

/**
 * The workspace's LinkedIn connect links: who each is for, what happened to it, and Revoke while it can still be used. Shown only when there
 * are links. `reloadKey` changes after a link is made so the list loads again. A list that fails to load leaves the page as it was.
 */
export function ConnectInvitesSection({ workspaceId, reloadKey }: { workspaceId: string | null; reloadKey: number }) {
  const [invites, setInvites] = useState<ConnectInvite[]>([]);
  const [revoking, setRevoking] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const { data } = await accountsApi.listConnectInvites(workspaceId);
      if (data && Array.isArray(data.invites)) setInvites(data.invites);
    } catch {
      // Older server without connect links, or a failed call: show nothing.
    }
  }, [workspaceId]);

  // Another workspace: forget the last one's links before loading.
  useEffect(() => setInvites([]), [workspaceId]);
  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const revoke = async (inv: ConnectInvite) => {
    if (!workspaceId) return;
    setRevoking(inv.id);
    const { error } = await accountsApi.revokeConnectInvite(inv.id, workspaceId);
    setRevoking(null);
    if (error) toast.error("Could not revoke the link", { description: error.message });
    else toast.success("Link revoked. It no longer works.");
    await load();
  };

  if (!workspaceId || invites.length === 0) return null;

  return (
    <SectionCard title="Connect links" description="Links you sent so someone can connect their LinkedIn account here." flush>
      <ul aria-label="Connect links" className="divide-y border-t">
        {invites.map((inv) => {
          const status = effectiveStatus(inv);
          const s = INVITE_STATUS[status];
          const made = [inv.created_by_name ? `Made by ${inv.created_by_name}` : "Made", formatInviteDate(inv.created_at)].filter(Boolean).join(" on ");
          return (
            <li key={inv.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 md:px-5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={inv.label ? "truncate text-sm font-medium" : "text-sm text-muted-foreground"}>{inv.label || "No label"}</span>
                  <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
                </div>
                <p className="mt-0.5 break-words text-sm text-muted-foreground">{inviteDetail(inv, status)}</p>
                <p className="text-xs text-muted-foreground">{made}</p>
              </div>
              {canRevoke(status) && (
                <Button type="button" variant="outline" size="sm" disabled={revoking === inv.id} onClick={() => void revoke(inv)} aria-label={`Revoke link ${inv.label || "with no label"}`}>
                  {revoking === inv.id && <Loader2 className="animate-spin" aria-hidden />}
                  Revoke
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}
