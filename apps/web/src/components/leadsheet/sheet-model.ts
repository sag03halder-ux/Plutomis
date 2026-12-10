import { SOURCE_LABELS, normalizeSource } from "@/components/lists/lists-model";

/** Pure helpers of the list detail page (`pages/LeadSheetDetails.tsx`): labels, the import percentage, the empty-state wording. Tested. */

export function formatSheetType(type?: string | null): string {
  if (!type) return "Unknown";
  const known = SOURCE_LABELS[normalizeSource(type)];
  if (known) return known;
  return type
    .split("_")
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/** Same arithmetic the Settings tab always used: people in the list over the import target (100 when none). */
export function importPercent(leadCount: number | null | undefined, target: number | null | undefined): number {
  return Math.min(100, Math.round(((leadCount || 0) / Math.max(1, target || 100)) * 100));
}

/** The sheets whose account is fixed once created. */
export const ACCOUNT_LOCKED_TYPES = ["incoming_invitations", "sent_connection_requests", "existing_connections"];

/** What to say, and which button to offer, when a list holds nobody. */
export function emptyPeopleCopy(sheetType: string): { title: string; body: string; action: string } {
  switch (sheetType) {
    case "incoming_invitations":
      return { title: "No invitations synced yet", body: "Sync pulls the connection invitations you have received into this list.", action: "Go to sync" };
    case "sent_connection_requests":
      return { title: "No sent requests synced yet", body: "Sync pulls your pending connection requests into this list.", action: "Go to sync" };
    case "existing_connections":
      return { title: "No connections imported yet", body: "Import brings the people you are already connected to into this list.", action: "Go to import" };
    case "feed_automation":
      return { title: "No people captured yet", body: "Run feed automation to capture people from your feed into this list.", action: "Go to feed automation" };
    case "custom_list":
      return { title: "No people yet", body: "Import a CSV file to fill this list.", action: "Import a file" };
    case "icp_daily":
      return { title: "No people yet", body: "Daily batches of people who match your ideal customer profile land here.", action: "Open daily leads" };
    default:
      return { title: "No people in this list yet", body: "Search, then pick the people to bring in.", action: "Add people" };
  }
}

/** The few fields of a connected LinkedIn account these screens read (the full type lives in shared-types). */
export interface AccountLike {
  id: string;
  name?: string | null;
  linkedinEmail?: string | null;
}
