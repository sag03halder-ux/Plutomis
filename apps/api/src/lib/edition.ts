/**
 * Plutomis Community edition: the limits of the free self-hosted edition, in one place.
 *
 * Plutomis Community is licensed under the Plutomis Community License 1.0 (see LICENSE). The features listed there as
 * Commercial Components (SSO, roles and permissions, audit logs, multiple workspaces, the AI SDR, AI steps in the
 * workflow builder, premium integrations, agency sub-accounts and white-label) are not part of this edition.
 */
export const EDITION = "community" as const;

export const COMMUNITY_LIMITS = {
    /** One workspace per installation's organization. */
    workspaces: 1,
    /** No roles and permissions: everyone in the workspace is treated as an owner. */
    roles: false,
    /** The AI SDR (reply bot, Assist and Autopilot) is not included. */
    aiSdr: false,
    /** No white-label: the "Powered by Plutomis" mark stays on. */
    whiteLabel: false,
    /** AI reply drafts per Inbox conversation, using the installer's own AI key. */
    inboxAiDraftsPerConversation: 3,
} as const;

/** The everyone-is-owner rule: any role a member holds is read as owner. */
export function communityRole<T extends string>(role: T | null | undefined): T | "owner" | null {
    return role ? "owner" : null;
}
