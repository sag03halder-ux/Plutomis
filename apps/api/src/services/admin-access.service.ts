import { queryOne } from "@plutomis/db";
import { adminAccess, parseAllowlist, type AdminAccess } from "../lib/platform-admin.js";

const FLAG_CACHE_MS = 30_000;
let flagged: { value: boolean; until: number } | null = null;

/** True when at least one user carries the platform operator flag. Cached for 30 seconds: it changes only when an operator is added. */
export async function anyPlatformAdminFlagged(): Promise<boolean> {
    if (flagged && flagged.until > Date.now()) return flagged.value;
    const row = await queryOne("SELECT 1 AS yes FROM user_profiles WHERE platform_admin = 1 LIMIT 1");
    flagged = { value: !!row, until: Date.now() + FLAG_CACHE_MS };
    return flagged.value;
}

export function resetAdminAccessCache(): void {
    flagged = null;
}

export interface AdminIdentity {
    role: string;
    banned: boolean;
    access: AdminAccess;
}

/** The user's role, ban state and whether the admin portal is open to them. One query for the user, plus the cached "is anyone flagged". */
export async function resolveAdminIdentity(userId: string, email: string | null | undefined): Promise<AdminIdentity | null> {
    const row = await queryOne(
        `SELECT u.banned AS banned, p.role AS role, p.platform_admin AS platform_admin
           FROM user u LEFT JOIN user_profiles p ON p.auth_user_id = u.id WHERE u.id = ? LIMIT 1`,
        [userId],
    );
    if (!row) return null;
    const role = row.role ?? "employee";
    const access = adminAccess({
        role,
        email,
        platformAdminFlag: Number(row.platform_admin ?? 0) === 1,
        allowlist: parseAllowlist(process.env.PLATFORM_ADMIN_EMAILS),
        anyFlagged: await anyPlatformAdminFlagged(),
    });
    return { role, banned: !!row.banned, access };
}
