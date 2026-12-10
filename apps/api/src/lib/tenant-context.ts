import { getPool } from "@plutomis/db";
import { query, queryOne } from "@plutomis/db";
export class TenantContext {
    workspaceId;
    userId;
    orgId;
    orgRole;
    constructor(workspaceId, userId, orgId = null, orgRole = null) {
        this.workspaceId = workspaceId;
        this.userId = userId;
        this.orgId = orgId;
        this.orgRole = orgRole;
    }
    /**
     * Resolve tenant context for a given user.
     */
    static async resolve(userId, workspaceId = null) {
        const memberRow = await queryOne(`SELECT organizationId, role FROM member
       WHERE userId = ?
       ORDER BY role = 'owner' DESC, createdAt ASC
       LIMIT 1`, [userId]);
        if (memberRow) {
            return new TenantContext(workspaceId ?? memberRow.organizationId, userId, memberRow.organizationId, memberRow.role);
        }
        // No org membership — return empty context.
        return new TenantContext(workspaceId ?? "", userId, null, null);
    }
    async runScoped(fn) {
        const pool = getPool();
        const conn = await pool.getConnection();
        try {
            await conn.query("SET @tenant_workspace_id = ?, @tenant_user_id = ?, @tenant_org_id = ?", [this.workspaceId, this.userId, this.orgId]);
            return await fn(conn);
        }
        finally {
            await conn.query("SET @tenant_workspace_id = NULL, @tenant_user_id = NULL, @tenant_org_id = NULL");
            conn.release();
        }
    }
    async scopedQuery(sql, params = []) {
        this.validateQueryScope(sql);
        return this.runScoped(async (conn) => {
            const [rows] = await conn.query(sql, params);
            return rows;
        });
    }
    async scopedQueryOne(sql, params = []) {
        this.validateQueryScope(sql);
        return this.runScoped(async (conn) => {
            const [rows] = await conn.query(sql, params);
            const typed = rows;
            return typed[0] ?? null;
        });
    }
    async scopedExecute(sql, params = []) {
        this.validateQueryScope(sql);
        return this.runScoped(async (conn) => {
            const [result] = await conn.execute(sql, params);
            return result;
        });
    }
    validateQueryScope(sql) {
        const lowerSql = sql.toLowerCase();
        if (lowerSql.includes("workspaces") || lowerSql.includes("user_profiles")) {
            return;
        }
        if (!lowerSql.includes("workspace_id") && !lowerSql.includes("organization_id") && !lowerSql.includes("v_")) {
            throw new Error(`SECURITY ERROR: Attempted to run unscoped query on tenant table. Query: ${sql.substring(0, 150)}`);
        }
    }
}
export async function getMembersForOrg(orgId) {
    return await query(`SELECT organizationId, role FROM member WHERE organizationId = ?`, [orgId]);
}
