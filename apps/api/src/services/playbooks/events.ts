/**
 * What a trigger instance looks like once it is found (by the scanner in sources.ts, or by a person marking how a meeting went), and the hand-off to
 * the queue: services never import BullMQ, server.ts installs the function that adds a job. When no queue is installed (tests, a missing Redis) the
 * caller processes the event itself.
 */
import { sha1, type Trigger, type TriggerEntity } from "../../lib/playbooks.js";

export const PLAYBOOKS_QUEUE = "playbooks";
export const PLAYBOOK_EVENT_JOB = "playbooks:event";
export const PLAYBOOK_RELEASE_JOB = "playbooks:release";
export const CRON_PLAYBOOKS_JOB = "cron:playbooks";

export type PlaybookEvent = {
    workspaceId: string;
    trigger: Trigger;
    /** the id of this instance of the trigger: a stage event, an activity event, "held:<booking>" ... Together with the rule and the entity it makes the fingerprint. */
    ref: string;
    occurredAt: number;
    entityType: TriggerEntity;
    entityId: string;
    leadId: string | null;
    personId: string | null;
    dealId: string | null;
    bookingId: string | null;
    campaignId: string | null;
    /** small facts the scanner already knows; the engine re-reads the records it acts on */
    facts?: { daysSilent?: number; startsAt?: number; stageName?: string; verdictBy?: "notes" | "person" };
};

export type JobData = { event: PlaybookEvent } | { release: { runId: string; workspaceId: string } };
type Enqueue = (name: string, data: JobData, o?: { jobId?: string; delayMs?: number }) => Promise<unknown> | unknown;

let enqueueFn: Enqueue | null = null;
export function installPlaybookQueue(fn: Enqueue | null) {
    enqueueFn = fn;
}
export const queueInstalled = () => enqueueFn !== null;

export const eventJobId = (e: PlaybookEvent) => `pbe-${sha1(`${e.workspaceId}|${e.trigger}|${e.entityId}|${e.ref}`)}`;

export async function enqueueEvent(e: PlaybookEvent): Promise<boolean> {
    if (!enqueueFn) return false;
    await enqueueFn(PLAYBOOK_EVENT_JOB, { event: e }, { jobId: eventJobId(e) });
    return true;
}
export async function enqueueRelease(workspaceId: string, runId: string): Promise<boolean> {
    if (!enqueueFn) return false;
    await enqueueFn(PLAYBOOK_RELEASE_JOB, { release: { runId, workspaceId } }, { jobId: `pbr-${runId}` });
    return true;
}
