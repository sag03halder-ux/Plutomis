/**
 * The person's answer to a question card (ask_choice): the browser sends the chosen option ids, the SERVER checks each one against the workspace and
 * writes the message that goes to the model. A name in that message comes from the database, never from the browser; an id that is not a record of
 * this workspace (or not the person's own sender account) is refused. The free text of "Something else" is the person's own typing, capped.
 */
import { z } from "zod";
import { QUESTION_TOPICS, type QuestionTopic } from "./ui-blocks.js";
import { ANSWER_PREFIX } from "./setup-flow.js";
import { dailyLeadsEnabled } from "../../queues/cron-daily-leads.job.js";

/**
 * "Build a new one from my ICP" is the Daily ICP leads sheet whenever that feature is on: new decision makers every day from companies hiring for
 * what the person sells. The answer used to reach the model as "build a new one from my ICP" only, and it built a one-time LinkedIn search sheet
 * instead (2026-11-15). The line now names the sheet type and how to create it; the create_lead_sheet tool refuses anything else (tools-copilot-build.ts).
 */
export function icpChoiceLine(): { line: string; label: string } {
    return dailyLeadsEnabled()
        ? { line: "- Lead sheet: build a new Daily ICP leads sheet from my ICP (create_lead_sheet with source_type icp_daily and the icp object; not a LinkedIn search sheet)", label: "Daily ICP leads from my ICP" }
        : { line: "- Lead sheet: a new one from my ICP (Daily ICP leads is not switched on: ask for a post link, a search link, or my connections, invitations or sent requests)", label: "Build a new one from my ICP" };
}

export const NEW_OPTION = "__new__";
export const ICP_OPTION = "__icp__";
export const OTHER_OPTION = "__other__";

export const CHOICE = z.object({
    topic: z.enum(QUESTION_TOPICS),
    id: z.string().min(1).max(64),
    other: z.string().max(300).optional(),
}).strict();
export type Choice = z.infer<typeof CHOICE>;

export class ChoiceError extends Error {
    status = 400;
    code = "bad_choice";
    constructor(message: string) {
        super(message);
        this.name = "ChoiceError";
    }
}

type Db = { query: (sql: string, params?: any[]) => Promise<any[]>; queryOne: (sql: string, params?: any[]) => Promise<any> };
export type Answer = { topic: QuestionTopic; id: string; label: string };

// eslint-disable-next-line no-control-regex
const plain = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const TOPIC_LABEL: Record<QuestionTopic, string> = { campaign: "Campaign", lead_sheet: "Lead sheet", sender: "Sender account", follow_up_mode: "Follow-ups" };

export async function resolveAnswers(db: Db, who: { workspaceId: string; userId: string }, choices: Choice[]): Promise<{ text: string; answers: Answer[] }> {
    const seen = new Set<string>();
    const lines: string[] = [];
    const answers: Answer[] = [];
    for (const c of choices) {
        if (seen.has(c.topic)) throw new ChoiceError("Each question can be answered once.");
        seen.add(c.topic);
        if (c.id === OTHER_OPTION) {
            const other = plain(c.other, 200);
            if (!other) throw new ChoiceError("Write your answer in the box, or pick one of the options.");
            if (c.topic === "sender") throw new ChoiceError("Pick one of your connected accounts.");
            lines.push(`- ${TOPIC_LABEL[c.topic]}: something else: ${other}`);
            answers.push({ topic: c.topic, id: OTHER_OPTION, label: other });
            continue;
        }
        let label: string;
        if (c.topic === "campaign") {
            if (c.id === NEW_OPTION) { lines.push("- Campaign: create a new campaign"); answers.push({ topic: c.topic, id: c.id, label: "Create a new campaign" }); continue; }
            const row = await db.queryOne(`SELECT id, name FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [c.id, who.workspaceId]);
            if (!row) throw new ChoiceError("That campaign was not found.");
            label = plain(row.name, 80) || "Untitled";
            lines.push(`- Campaign: "${label}" (id ${row.id})`);
        } else if (c.topic === "lead_sheet") {
            if (c.id === ICP_OPTION) { const icp = icpChoiceLine(); lines.push(icp.line); answers.push({ topic: c.topic, id: c.id, label: icp.label }); continue; }
            const row = await db.queryOne(`SELECT id, name FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [c.id, who.workspaceId]);
            if (!row) throw new ChoiceError("That lead sheet was not found.");
            label = plain(row.name, 80) || "Untitled";
            lines.push(`- Lead sheet: "${label}" (id ${row.id})`);
        } else if (c.topic === "sender") {
            const row = await db.queryOne(`SELECT id, account_name, status FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ? AND user_id = ?) LIMIT 1`, [c.id, who.workspaceId, who.userId]);
            if (!row || (row.status && row.status !== "active")) throw new ChoiceError("That account was not found.");
            label = plain(row.account_name, 80) || "Account";
            lines.push(`- Sender account: "${label}" (id ${row.id})`);
        } else {
            if (c.id !== "template" && c.id !== "ai_sop") throw new ChoiceError("Pick Write it myself or Written by AI from my SOP.");
            label = c.id === "ai_sop" ? "Written by AI from my SOP (Pluto follow-ups, mode ai_sop on every step)" : "Write it myself (fixed text, no mode on any step)";
            lines.push(`- Follow-ups: ${label}`);
        }
        answers.push({ topic: c.topic, id: c.id, label });
    }
    return { text: `${ANSWER_PREFIX}\n${lines.join("\n")}`, answers };
}
