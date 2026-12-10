/**
 * Applying or dismissing an agent proposal. The proposal row is the only thing
 * the browser references (by id), so neither the model nor the client can change
 * what gets applied. The claim is atomic (pending -> applying) so a double click
 * cannot apply twice, and the diff is recomputed against the CURRENT setup: if
 * the user changed things since the proposal was made, it is marked stale and
 * nothing is applied.
 */

import { applySetupChanges, diffSetup, formFromState } from "../../lib/agent-setup-changes.js";
import { SETTINGS_INPUT } from "../../lib/content-automation-schema.js";
import { loadContentAutomation, saveContentAutomation } from "../content-automation.service.js";

export class ProposalError extends Error {
    constructor(message, code, status = 400) {
        super(message);
        this.code = code;
        this.status = status;
    }
}

const normalize = (json) => {
    try { return JSON.stringify(JSON.parse(json)); } catch { return String(json); }
};

export async function applyProposal(db, { proposalId, workspaceId, userId, queues, log }) {
    const { queryOne, execute } = db;
    const row = await queryOne(`SELECT * FROM agent_proposals WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1`, [proposalId, workspaceId, userId]);
    if (!row)
        throw new ProposalError("Proposal not found.", "not_found", 404);
    if (row.status !== "pending")
        throw new ProposalError(`This proposal was already ${row.status}.`, "not_pending", 409);

    // Atomic claim: only one caller can move pending -> applying.
    const claim = await execute(`UPDATE agent_proposals SET status = 'applying' WHERE id = ? AND status = 'pending'`, [proposalId]);
    if (claim.affectedRows !== 1)
        throw new ProposalError("This proposal is already being applied.", "not_pending", 409);

    const release = (status) => execute(`UPDATE agent_proposals SET status = ? WHERE id = ?`, [status, proposalId]);
    try {
        const state = await loadContentAutomation(db, workspaceId);
        const before = formFromState(state);
        const after = applySetupChanges(before, JSON.parse(row.changes));
        if (JSON.stringify(diffSetup(before, after)) !== normalize(row.diff)) {
            await release("stale");
            throw new ProposalError("Your setup changed since this was proposed, so nothing was applied. Ask me again and I will work from the current setup.", "stale", 409);
        }
        const parsed = SETTINGS_INPUT.safeParse(after);
        if (!parsed.success) {
            await release("pending");
            throw new ProposalError("That change is no longer valid: " + parsed.error.issues[0]?.message, "invalid", 400);
        }
        const result = await saveContentAutomation(db, { workspaceId, userId, input: parsed.data, queues, log });
        await execute(`UPDATE agent_proposals SET status = 'applied', applied_at = NOW(3) WHERE id = ?`, [proposalId]);
        return result;
    }
    catch (err) {
        if (!(err instanceof ProposalError))
            await release("pending"); // a failure while saving must not burn the proposal
        throw err;
    }
}

export async function dismissProposal(db, { proposalId, workspaceId, userId }) {
    const res = await db.execute(`UPDATE agent_proposals SET status = 'dismissed' WHERE id = ? AND workspace_id = ? AND user_id = ? AND status = 'pending'`, [proposalId, workspaceId, userId]);
    if (res.affectedRows !== 1)
        throw new ProposalError("Nothing to dismiss: the proposal is missing or already handled.", "not_pending", 409);
}
