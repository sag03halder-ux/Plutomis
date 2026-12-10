/**
 * zod 3 schemas for the Tasks API (contract: routes/tasks/index.ts). Violations are reported through
 * lib/limits-zod.ts like every other route, so the client always gets `violations[]` with field names.
 */
import { z } from "zod";
import { isValidEntityId } from "@plutomis/shared-constants";

export const TASK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "canceled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const OPEN_STATUSES: TaskStatus[] = ["backlog", "todo", "in_progress", "in_review"];

/** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export const TASK_PRIORITIES = [0, 1, 2, 3, 4] as const;

/** What a task may link to. Every one of these has a workspace resolver (lib/task-entity-resolvers.ts). */
export const TASK_LINK_TYPES = ["lead", "lead_sheet", "campaign", "post", "proposal", "user", "task"] as const;
export type TaskLinkType = (typeof TASK_LINK_TYPES)[number];

export const LIMITS_TASKS = { titleMax: 300, descriptionMax: 20000, commentMax: 10000, linksMax: 20, projectNameMax: 80 } as const;

const title = z
    .string({ required_error: "title is required", invalid_type_error: "title must be text" })
    .trim()
    .min(1, "title must be 1 to 300 characters")
    .max(LIMITS_TASKS.titleMax, "title must be 1 to 300 characters");
const description = z.string({ invalid_type_error: "description_md must be text" }).max(LIMITS_TASKS.descriptionMax, "description_md must be at most 20000 characters");
const status = z.enum(TASK_STATUSES, { errorMap: () => ({ message: `status must be one of ${TASK_STATUSES.join(", ")}` }) });
const priority = z
    .number({ invalid_type_error: "priority must be 0 to 4" })
    .int("priority must be 0 to 4")
    .min(0, "priority must be 0 to 4")
    .max(4, "priority must be 0 to 4");
const entityId = z.string().refine((v) => isValidEntityId(v), "must be a valid id");
/** Clients may repeat the workspace in the body; the guard has already checked it matches the header. */
const ws = { workspace_id: z.string().max(255).optional() };
const userId = z.string().min(1, "must be a user id").max(255, "must be a user id");

/** ISO date-time, or a plain date (read as 00:00 UTC). Parsed to a Date; null clears where the field allows it. */
const dueAt = z
    .string({ invalid_type_error: "due_at must be an ISO date-time" })
    .refine((v) => /^\d{4}-\d{2}-\d{2}([T ].+)?$/.test(v) && !Number.isNaN(new Date(v.length === 10 ? `${v}T00:00:00Z` : v).getTime()), "due_at must be an ISO date-time")
    .transform((v) => new Date(v.length === 10 ? `${v}T00:00:00Z` : v));

export const linkInput = z
    .object({
        type: z.enum(TASK_LINK_TYPES, { errorMap: () => ({ message: `type must be one of ${TASK_LINK_TYPES.join(", ")}` }) }),
        id: entityId,
    })
    .strict();
export type LinkBody = z.infer<typeof linkInput>;
export const linkRouteBody = linkInput.extend({ workspace_id: z.string().max(255).optional() });

export const createTaskBody = z
    .object({
        title,
        description_md: description.optional(),
        status: status.optional(),
        priority: priority.optional(),
        assignee_user_id: userId.nullish(),
        project_id: entityId.nullish(),
        due_at: dueAt.nullish(),
        links: z.array(linkInput).max(LIMITS_TASKS.linksMax, "links must have at most 20 entries").optional(),
        ...ws,
    })
    .strict();
export type CreateTaskBody = z.infer<typeof createTaskBody>;

export const updateTaskBody = z
    .object({
        version: z
            .number({ required_error: "version is required", invalid_type_error: "version must be the number you last read" })
            .int("version must be the number you last read")
            .min(1, "version must be the number you last read"),
        title: title.optional(),
        description_md: description.optional(),
        status: status.optional(),
        priority: priority.optional(),
        assignee_user_id: userId.nullable().optional(),
        project_id: entityId.nullable().optional(),
        due_at: dueAt.nullable().optional(),
        sort_order: z.number({ invalid_type_error: "sort_order must be a number" }).finite("sort_order must be a number").min(-1e12).max(1e12).optional(),
        ...ws,
    })
    .strict();
export type UpdateTaskBody = z.infer<typeof updateTaskBody>;

export const commentBody = z
    .object({
        body_md: z
            .string({ required_error: "body_md is required", invalid_type_error: "body_md must be text" })
            .refine((v) => v.trim().length >= 1, "body_md must be 1 to 10000 characters")
            .refine((v) => v.length <= LIMITS_TASKS.commentMax, "body_md must be 1 to 10000 characters"),
        ...ws,
    })
    .strict();

export const listTasksQuery = z
    .object({
        status: z.string().optional(),
        assignee: z.string().min(1).max(255).optional(),
        project_id: z.string().min(1).max(128).optional(),
        priority: z.string().optional(),
        linked_type: z.string().optional(),
        linked_id: z.string().optional(),
        q: z.string().max(200).optional(),
        limit: z.coerce.number({ invalid_type_error: "limit must be 1 to 500" }).int("limit must be 1 to 500").min(1, "limit must be 1 to 500").max(500, "limit must be 1 to 500").optional(),
        cursor: z.string().max(500).optional(),
        // sent by clients as part of the workspace header fallback; the guard already checked it
        workspace_id: z.string().optional(),
    })
    .strict();

const projectKey = z
    .string({ invalid_type_error: "key must be 2 to 6 uppercase letters" })
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => /^[A-Z]{2,6}$/.test(v), "key must be 2 to 6 uppercase letters");
const color = z
    .string({ invalid_type_error: "color must be text" })
    .regex(/^[A-Za-z0-9#(),.% -]{1,32}$/, "color must be a short color value such as #3b82f6");

export const createProjectBody = z
    .object({
        name: z
            .string({ required_error: "name is required", invalid_type_error: "name must be text" })
            .trim()
            .min(1, "name must be 1 to 80 characters")
            .max(LIMITS_TASKS.projectNameMax, "name must be 1 to 80 characters"),
        key: projectKey.optional(),
        color: color.nullish(),
        ...ws,
    })
    .strict();

export const updateProjectBody = z
    .object({
        name: createProjectBody.shape.name.optional(),
        color: color.nullable().optional(),
        archived: z.boolean({ invalid_type_error: "archived must be true or false" }).optional(),
        ...ws,
    })
    .strict();
