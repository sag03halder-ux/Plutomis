"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { accountsApi } from "@/lib/api/accounts-api";
import type { EmailAccount } from "@/lib/api/accounts-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAuth } from "@/contexts/AuthContext";
import { orgApi, type OrgSeats } from "@/lib/api/org-api";
import { connectRefusalMessage, mySeatView } from "@/components/org/org-model";
import { mapEmailAccount, mapLinkedInAccount } from "./accounts-model";
import type { EmailRow, LinkedInRow } from "./types";
import { fetchMe } from "@/lib/me-cache";


interface Profile {
  active_seats: number;
  subscription_status: string | null;
  subscription_expires: string | null;
  price_per_seat: string;
}

/**
 * Everything the Accounts page loads and every call it can make, in one place. The calls are the ones the page always
 * made (list, connect, reconnect, refresh, delete, the seats count); only where they live has changed. Nothing here runs a
 * mutation on its own: each is a function the page calls from an explicit click.
 */
export function useAccountsData() {
  const { workspaceId, isLoading: workspaceLoading } = useWorkspace();
  const { user } = useAuth();

  const [linkedin, setLinkedin] = useState<LinkedInRow[]>([]);
  const [email, setEmail] = useState<EmailRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errors, setErrors] = useState<{ linkedin: string | null; email: string | null }>({ linkedin: null, email: null });
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileFailed, setProfileFailed] = useState(false);
  // The organization's shared seat pool. null = not known (an older server, a failed call): the screens then use the person's own seats as before.
  const [orgSeats, setOrgSeats] = useState<OrgSeats | null>(null);
  // Seats belong to the account owner, not to one workspace: count the LinkedIn accounts across all of their workspaces.
  const [allWorkspacesCount, setAllWorkspacesCount] = useState<number | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [emailRefreshingId, setEmailRefreshingId] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const applyLinkedIn = useCallback((res: { data: unknown; error: { message: string } | null }) => {
    if (res.error) {
      setLinkedin([]);
      setErrors((e) => ({ ...e, linkedin: res.error!.message }));
    } else {
      setLinkedin(Array.isArray(res.data) ? res.data.map(mapLinkedInAccount) : []);
      setErrors((e) => ({ ...e, linkedin: null }));
    }
  }, []);

  const applyEmail = useCallback((res: { data: unknown; error: { message: string } | null }) => {
    if (res.error) {
      setEmail([]);
      setErrors((e) => ({ ...e, email: res.error!.message }));
    } else {
      setEmail(Array.isArray(res.data) ? (res.data as EmailAccount[]).map(mapEmailAccount).filter((x): x is EmailRow => !!x) : []);
      setErrors((e) => ({ ...e, email: null }));
    }
  }, []);

  // One initial load: subscription, LinkedIn and email accounts in parallel. Later reloads do not flip `isLoading`.
  useEffect(() => {
    if (!workspaceId) {
      // No active workspace (yet): show the page instead of spinning forever.
      if (!workspaceLoading) setIsLoading(false);
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    Promise.all([
      fetchMe().catch(() => null),
      accountsApi.listLinkedInAccounts({ workspace_id: workspaceId }),
      accountsApi.listEmailAccounts(workspaceId),
      orgApi.seats().catch(() => null),
    ])
      .then(([profileRes, linkedInRes, emailRes, seatsRes]) => {
        if (cancelled) return;
        setOrgSeats(seatsRes);
        if (profileRes?.success && profileRes.data) {
          setProfile(profileRes.data);
          setProfileFailed(false);
        } else {
          // Not "no subscription": we do not know. A failed /me must never read as zero seats.
          setProfileFailed(true);
        }
        applyLinkedIn(linkedInRes);
        applyEmail(emailRes);
      })
      .catch(() => {
        if (cancelled) return;
        setErrors({ linkedin: "Could not reach the server.", email: "Could not reach the server." });
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, workspaceLoading, applyLinkedIn, applyEmail, reloadTick]);

  useEffect(() => {
    // The server's workspace guard wants x-workspace-id on this call too, so wait for the workspace.
    if (!user?.id || !workspaceId) return;
    let cancelled = false;
    accountsApi.listLinkedInAccounts({ user_id: user.id }).then(({ data }) => {
      if (!cancelled && Array.isArray(data)) setAllWorkspacesCount(data.length);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id, workspaceId, linkedin.length]);

  const loadLinkedIn = useCallback(async () => {
    if (!workspaceId) return;
    applyLinkedIn(await accountsApi.listLinkedInAccounts({ workspace_id: workspaceId }));
  }, [workspaceId, applyLinkedIn]);

  const loadEmail = useCallback(async () => {
    if (!workspaceId) return;
    applyEmail(await accountsApi.listEmailAccounts(workspaceId));
  }, [workspaceId, applyEmail]);

  /** Runs the whole first load again (the error card's Try again). */
  const retry = useCallback(() => setReloadTick((n) => n + 1), []);

  /* ─── subscription ─── */
  const activeSeats = profile?.active_seats ?? 0;
  const subscriptionStatus = profile?.subscription_status ?? null;
  const subscriptionExpires = profile?.subscription_expires ?? null;
  const daysRemaining = subscriptionExpires ? Math.ceil((new Date(subscriptionExpires).getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : null;
  const isCanceled = subscriptionStatus === "canceled";
  const isTrial = daysRemaining !== null && daysRemaining > 0 && subscriptionStatus === "trialing";
  const hasAccessUntilExpiration = isCanceled && daysRemaining !== null && daysRemaining > 0 && activeSeats > 0;
  const hasActiveSubscription = activeSeats > 0 || hasAccessUntilExpiration;
  const connectedCount = allWorkspacesCount ?? linkedin.length;
  // Organization seats: when the pool is known it decides whether Connect may run and what the meter says.
  const mySeat = mySeatView(orgSeats);

  /* ─── actions (each is called from an explicit click) ─── */

  const connectLinkedIn = async () => {
    if (!workspaceId) {
      toast.error("No workspace selected. Please select a workspace first.");
      return;
    }
    setIsConnecting(true);
    const { data, error } = await accountsApi.generateLinkedInAuthLink({ workspace_id: workspaceId });
    if (error) {
      // The server refuses a connection without a seat or past the seat's limit: say it in the same words as the page.
      const refused = error.code === "seat_required" || error.code === "seat_limit_reached" || error.code === "no_seats_available";
      if (refused) {
        const fresh = await orgApi.seats().catch(() => null);
        if (fresh) setOrgSeats(fresh);
        toast.error(connectRefusalMessage(error.code ?? null, error.message, mySeatView(fresh ?? orgSeats), "linkedin"));
      } else {
        toast.error("Failed to generate auth link", { description: error.message });
      }
      setIsConnecting(false);
      return;
    }
    if (data?.url) {
      window.location.href = data.url;
    } else {
      toast.success("Redirect to LinkedIn to connect your account.");
      setIsConnecting(false);
    }
  };

  /** `id` is our database id of the account. */
  const reconnectLinkedIn = async (id: string) => {
    setIsConnecting(true);
    const { data, error } = await accountsApi.generateReconnectLink({ account_id: id });
    setIsConnecting(false);
    if (error) {
      toast.error("Failed to generate reconnect link", { description: error.message });
      return;
    }
    if (data?.url) window.location.href = data.url;
  };

  /** `key` is the Unipile account id when there is one, else the database id (what the API call has always been given). */
  const refreshLinkedIn = async (key: string) => {
    setRefreshingId(key);
    const { data, error } = await accountsApi.refreshLinkedInAccount({ account_id: key });
    if (error) {
      toast.error("Failed to refresh account", { description: error.message });
      setRefreshingId(null);
      return;
    }
    toast.success("Account data refreshed.", { description: data ? "Syncing from LinkedIn..." : undefined });
    await loadLinkedIn();
    // Confirm the Sales Navigator entitlement: the backend asks Unipile whether this account holds a seat.
    const verifyResult = await accountsApi.verifySalesNav({ account_id: key });
    const verification = verifyResult.error ? null : verifyResult.data;
    if (verification?.verified) {
      toast.success("Sales Navigator detected on this account");
    } else if (verification?.source === "unipile") {
      // Only conclude "not detected" from a live lookup.
      toast.info("Sales Navigator not detected on this account", {
        description: "If this account has a Sales Navigator seat, reconnect it to grant the scope.",
      });
    }
    setRefreshingId(null);
  };

  /** Disconnects the account. The server pauses the campaigns that send from it and says how many. */
  const deleteLinkedIn = async (key: string) => {
    const { data, error } = await accountsApi.disconnectLinkedInAccount(key);
    if (error) {
      toast.error("Failed to delete account", { description: error.message });
      return false;
    }
    const paused = data?.paused_campaigns_count ?? 0;
    toast.success("Account disconnected.", paused > 0 ? { description: `${paused} ${paused === 1 ? "campaign was" : "campaigns were"} paused because ${paused === 1 ? "it" : "they"} sent from this account.` } : undefined);
    // The row is keyed by the database id but the request carries the Unipile id when there is one.
    setLinkedin((prev) => prev.filter((a) => a.id !== key && a.account_id !== key));
    return true;
  };

  const refreshEmail = async (id: string) => {
    if (!workspaceId) return;
    setEmailRefreshingId(id);
    const { data, error } = await accountsApi.refreshEmailAccount(id, workspaceId);
    if (error) {
      toast.error("Failed to refresh email account", { description: error.message });
      setEmailRefreshingId(null);
      return;
    }
    // The refresh endpoint answers { connected, imap_connected, imap_skipped, error }.
    const result = (data ?? {}) as { connected?: boolean; imap_connected?: boolean | null; imap_skipped?: boolean; error?: string };
    if (result.connected === false) {
      toast.error("Email account could not be verified", { description: result.error || "The SMTP server rejected the connection." });
    } else if (result.imap_connected === false) {
      toast.warning("Account re-verified, but IMAP failed", { description: result.error || "Could not connect to the IMAP server." });
    } else {
      toast.success("Email account verified", { description: result.imap_skipped ? "SMTP reachable." : "SMTP and IMAP reachable." });
    }
    await loadEmail();
    setEmailRefreshingId(null);
  };

  const deleteEmail = async (id: string) => {
    if (!workspaceId) return false;
    const { error } = await accountsApi.deleteEmailAccount(id, workspaceId);
    if (error) {
      toast.error("Failed to delete email account", { description: error.message });
      return false;
    }
    toast.success("Email account disconnected.");
    setEmail((prev) => prev.filter((a) => a.id !== id));
    return true;
  };

  /** After a settings save the modal hands back the row the server returned. */
  const applySavedLinkedIn = (row: LinkedInRow) =>
    setLinkedin((prev) =>
      prev.map((a) =>
        a.id === row.id
          ? {
              ...a,
              weekly_connection_limit: row.weekly_connection_limit ?? a.weekly_connection_limit,
              weekly_message_limit: row.weekly_message_limit ?? a.weekly_message_limit,
              weekly_inmail_limit: row.weekly_inmail_limit ?? a.weekly_inmail_limit,
              delays: { ...a.delays, ...row.delays },
            }
          : a,
      ),
    );
  const applySavedEmail = (row: EmailRow) => setEmail((prev) => prev.map((a) => (a.id === row.id ? { ...a, ...row, workspace_name: a.workspace_name } : a)));

  return {
    workspaceId,
    isLoading,
    errors,
    linkedin,
    email,
    retry,
    loadEmail,
    profileFailed: profileFailed && !profile,
    activeSeats,
    connectedCount,
    seatsKnown: !!profile,
    mySeat,
    hasActiveSubscription,
    isTrial,
    daysRemaining,
    isConnecting,
    refreshingId,
    emailRefreshingId,
    connectLinkedIn,
    reconnectLinkedIn,
    refreshLinkedIn,
    deleteLinkedIn,
    refreshEmail,
    deleteEmail,
    applySavedLinkedIn,
    applySavedEmail,
  };
}
