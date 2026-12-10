/**
 * Which organization's brand a signed-in person sees (org-subscriptions R9). Branding belongs to the ORGANIZATION, never to a
 * workspace: a person has one organization, so their brand is that organization's brand on every workspace they open.
 * Order (the host check is done by the caller before this):
 *   1. a verified custom domain by host,
 *   2. the signed-in user's organization (their membership; owner role first if there are several, legacy rows).
 */
import { queryOne } from "@plutomis/db";

export async function brandOrgForUser(userId: string): Promise<any | null> {
    return (
        (await queryOne(
            `SELECT o.* FROM organizations o
               JOIN member m ON m.organizationId = o.id
              WHERE m.userId = ?
              ORDER BY m.role = 'owner' DESC
              LIMIT 1`,
            [userId],
        )) ?? null
    );
}
