/** Lead and person ids named in a request are proven to be in the workspace; missing and foreign ids give the same 404. */
import { assertEntitiesInWorkspace, EntityRefError, type EntityRef } from "../../lib/entity-resolvers.js";
import { notFound } from "./common.js";
import "../crm/common.js";

export async function assertLeadPerson(workspaceId: string, leadId?: string | null, personId?: string | null): Promise<void> {
    const refs: EntityRef[] = [];
    if (leadId) refs.push({ type: "lead", id: leadId });
    if (personId) refs.push({ type: "person", id: personId });
    if (refs.length === 0) return;
    try {
        await assertEntitiesInWorkspace(workspaceId, refs);
    } catch (err) {
        if (err instanceof EntityRefError) throw notFound(refs.length === 1 ? (refs[0].type === "lead" ? "Lead" : "Person") : "Lead or person");
        throw err;
    }
}
