import { z } from "zod";
/** Appwrite / legacy document IDs (e.g. 69f500470007918aefe9) — not RFC UUIDs. */
export const documentIdSchema = z.string().min(1).max(255);
export const workspaceIdSchema = documentIdSchema;
export const workspaceBodySchema = z.object({
    workspace_id: workspaceIdSchema,
});
