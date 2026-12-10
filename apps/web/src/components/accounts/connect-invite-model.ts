import type { ConnectInvite, ConnectInviteStatus } from "@/lib/api/accounts-api";
import type { Tone } from "@/components/ds/tone";

/** A date and time in the person's own locale, for example "4 Dec 2026, 10:30". Empty for a value that is not a date. */
export function formatInviteDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** A waiting link whose time has passed is expired, even before the server has marked it so. */
export function effectiveStatus(inv: Pick<ConnectInvite, "status" | "expires_at">, now = Date.now()): ConnectInviteStatus {
  if ((inv.status === "pending" || inv.status === "opened") && new Date(inv.expires_at).getTime() <= now) return "expired";
  return inv.status;
}

export const INVITE_STATUS: Record<ConnectInviteStatus, { label: string; tone: Tone }> = {
  pending: { label: "Not opened yet", tone: "neutral" },
  opened: { label: "Opened", tone: "info" },
  connected: { label: "Connected", tone: "success" },
  refused: { label: "Not connected", tone: "danger" },
  revoked: { label: "Revoked", tone: "neutral" },
  expired: { label: "Expired", tone: "neutral" },
};

export function canRevoke(status: ConnectInviteStatus): boolean {
  return status === "pending" || status === "opened";
}

/** The second line of a link's row: what happened, or until when it works. */
export function inviteDetail(inv: ConnectInvite, status: ConnectInviteStatus): string {
  switch (status) {
    case "connected":
      return inv.account_name ? `Connected ${inv.account_name}` : "Account connected";
    case "refused":
      return inv.refusal_message || "The account could not be connected";
    case "revoked":
      return "Turned off";
    case "expired":
      return `Expired ${formatInviteDate(inv.expires_at)}`;
    default:
      return `Expires ${formatInviteDate(inv.expires_at)}`;
  }
}
