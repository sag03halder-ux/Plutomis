/**
 * Custom properties (migration 39): definitions with options, typed values per person, company or deal, and the SQL
 * that filters a list by them. Every value goes through validatePropertyValue and a change writes a property_changed
 * activity event with before and after. Every statement is scoped by workspace_id; definition and option ids from
 * the client are looked up in the workspace and answer the same 404 as a missing id.
 */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import {
    CRM_LIMITS,
    FILTER_OPS,
    KEY_RE,
    PROPERTY_DATA_TYPES,
    SENSITIVE_MESSAGE,
    keyFromLabel,
    readStoredValue,
    sensitiveMatch,
    validatePropertyValue,
    type PropertyDataType,
    type PropertyObjectType,
} from "../../lib/crm-properties.js";
import { CrmError, badRequest, conflict, logCrmActivity, memberIdSet, notFound, requireAdmin, requireWrite, type CrmContext } from "./common.js";

export type PropertyOption = { id: string; label: string; color: string | null; sort: number };
export type PropertyDefinition = {
    id: string;
    object_type: PropertyObjectType;
    key: string;
    label: string;
    data_type: PropertyDataType;
    is_multi: boolean;
    is_system: boolean;
    agent_writable: boolean;
    sort: number;
    options: PropertyOption[];
};

function mapDef(r: any, options: PropertyOption[]): PropertyDefinition {
    return {
        id: r.id,
        object_type: r.object_type,
        key: r.key,
        label: r.label,
        data_type: r.data_type,
        is_multi: !!r.is_multi,
        is_system: !!r.is_system,
        agent_writable: !!r.agent_writable,
        sort: Number(r.sort ?? 0),
        options,
    };
}

export async function listDefinitions(workspaceId: string, objectType?: PropertyObjectType): Promise<PropertyDefinition[]> {
    const params: (string | number)[] = [workspaceId];
    let where = "workspace_id = ?";
    if (objectType) {
        where += " AND object_type = ?";
        params.push(objectType);
    }
    const defs = (await query(`SELECT * FROM property_definitions WHERE ${where} ORDER BY sort, label LIMIT 500`, params)) as any[];
    if (defs.length === 0) return [];
    const opts = (await query(
        `SELECT id, definition_id, label, color, sort FROM property_options WHERE workspace_id = ? AND definition_id IN (${defs.map(() => "?").join(",")}) ORDER BY sort, label`,
        [workspaceId, ...defs.map((d) => d.id)],
    )) as any[];
    const byDef = new Map<string, PropertyOption[]>();
    for (const o of opts) {
        const list = byDef.get(o.definition_id) ?? [];
        list.push({ id: o.id, label: o.label, color: o.color ?? null, sort: Number(o.sort) });
        byDef.set(o.definition_id, list);
    }
    return defs.map((d) => mapDef(d, byDef.get(d.id) ?? []));
}

export async function getDefinition(workspaceId: string, id: string): Promise<PropertyDefinition> {
    const rows = (await query(`SELECT * FROM property_definitions WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId])) as any[];
    if (rows.length === 0) throw notFound("Property");
    const opts = (await query(`SELECT id, label, color, sort FROM property_options WHERE workspace_id = ? AND definition_id = ? ORDER BY sort, label`, [workspaceId, id])) as any[];
    return mapDef(rows[0], opts.map((o) => ({ id: o.id, label: o.label, color: o.color ?? null, sort: Number(o.sort) })));
}

export type OptionInput = { id?: string; label: string; color?: string | null };

function checkOptions(dataType: PropertyDataType, options: OptionInput[] | undefined): void {
    if (!options) return;
    if (dataType !== "select" && dataType !== "multi_select") {
        if (options.length > 0) throw badRequest("Only select properties have options");
        return;
    }
    if (options.length > CRM_LIMITS.maxOptionsPerDefinition) throw badRequest(`At most ${CRM_LIMITS.maxOptionsPerDefinition} options`);
    const seen = new Set<string>();
    for (const o of options) {
        const label = o.label.trim();
        if (!label) throw badRequest("An option needs a label");
        const norm = label.toLowerCase();
        if (seen.has(norm)) throw badRequest(`Duplicate option: ${label}`);
        seen.add(norm);
        const hit = sensitiveMatch(label);
        if (hit) throw new CrmError(400, "sensitive_label", SENSITIVE_MESSAGE, { matched: hit });
    }
}

export async function createDefinition(
    ctx: CrmContext,
    input: { object_type: PropertyObjectType; label: string; key?: string; data_type: PropertyDataType; options?: OptionInput[]; agent_writable?: boolean },
): Promise<PropertyDefinition> {
    requireAdmin(ctx);
    const label = input.label.trim();
    if (!label) throw badRequest("A label is required");
    if (!(PROPERTY_DATA_TYPES as readonly string[]).includes(input.data_type)) throw badRequest("Unknown property type");
    const key = input.key ? input.key.trim() : keyFromLabel(label);
    if (!KEY_RE.test(key)) throw badRequest("The key must be lowercase letters, digits and underscores, starting with a letter");
    const hit = sensitiveMatch(label, key);
    if (hit) throw new CrmError(400, "sensitive_label", SENSITIVE_MESSAGE, { matched: hit });
    checkOptions(input.data_type, input.options);

    const count = (await query(`SELECT COUNT(*) AS n FROM property_definitions WHERE workspace_id = ? AND object_type = ?`, [ctx.workspaceId, input.object_type])) as any[];
    if (Number(count[0]?.n ?? 0) >= CRM_LIMITS.maxDefinitionsPerType) {
        throw new CrmError(409, "limit_reached", `A workspace can have at most ${CRM_LIMITS.maxDefinitionsPerType} custom properties per object type`);
    }
    const id = randomUUID();
    const sortRow = (await query(`SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM property_definitions WHERE workspace_id = ? AND object_type = ?`, [ctx.workspaceId, input.object_type])) as any[];
    try {
        await execute(
            `INSERT INTO property_definitions (id, workspace_id, object_type, \`key\`, label, data_type, is_multi, agent_writable, sort, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ctx.workspaceId, input.object_type, key, label, input.data_type, input.data_type === "multi_select" ? 1 : 0, input.agent_writable ? 1 : 0, Number(sortRow[0]?.n ?? 1), ctx.userId],
        );
    } catch (err: any) {
        if (err?.code === "ER_DUP_ENTRY") throw conflict(`A ${input.object_type} property with the key "${key}" already exists`);
        throw err;
    }
    await writeOptions(ctx.workspaceId, id, input.options ?? [], null);
    return getDefinition(ctx.workspaceId, id);
}

async function writeOptions(workspaceId: string, definitionId: string, options: OptionInput[], existing: PropertyOption[] | null): Promise<void> {
    const keep = new Set<string>();
    let sort = 0;
    for (const o of options) {
        sort++;
        const label = o.label.trim();
        if (o.id) {
            if (!existing?.some((e) => e.id === o.id)) throw notFound("Option");
            keep.add(o.id);
            await execute(`UPDATE property_options SET label = ?, color = ?, sort = ? WHERE id = ? AND workspace_id = ? AND definition_id = ?`, [label, o.color ?? null, sort, o.id, workspaceId, definitionId]);
        } else {
            await execute(`INSERT INTO property_options (id, workspace_id, definition_id, label, color, sort) VALUES (?, ?, ?, ?, ?, ?)`, [randomUUID(), workspaceId, definitionId, label, o.color ?? null, sort]);
        }
    }
    for (const e of existing ?? []) {
        if (keep.has(e.id)) continue;
        await execute(`DELETE FROM property_options WHERE id = ? AND workspace_id = ? AND definition_id = ?`, [e.id, workspaceId, definitionId]);
        // values that pointed at the removed option go with it
        await execute(`DELETE FROM property_values WHERE workspace_id = ? AND definition_id = ? AND value_text = ?`, [workspaceId, definitionId, e.id]);
        const multi = (await query(`SELECT object_type, object_id, value_json FROM property_values WHERE workspace_id = ? AND definition_id = ? AND value_json LIKE ?`, [workspaceId, definitionId, `%"${e.id}"%`])) as any[];
        for (const m of multi) {
            const left = (JSON.parse(m.value_json) as string[]).filter((x) => x !== e.id);
            if (left.length === 0) await execute(`DELETE FROM property_values WHERE workspace_id = ? AND object_type = ? AND object_id = ? AND definition_id = ?`, [workspaceId, m.object_type, m.object_id, definitionId]);
            else await execute(`UPDATE property_values SET value_json = ? WHERE workspace_id = ? AND object_type = ? AND object_id = ? AND definition_id = ?`, [JSON.stringify(left), workspaceId, m.object_type, m.object_id, definitionId]);
        }
    }
}

export async function updateDefinition(
    ctx: CrmContext,
    id: string,
    input: { label?: string; options?: OptionInput[]; agent_writable?: boolean },
): Promise<PropertyDefinition> {
    requireAdmin(ctx);
    const def = await getDefinition(ctx.workspaceId, id);
    if (def.is_system) throw new CrmError(403, "forbidden", "System properties cannot be changed");
    if (input.label !== undefined) {
        const label = input.label.trim();
        if (!label) throw badRequest("A label is required");
        const hit = sensitiveMatch(label);
        if (hit) throw new CrmError(400, "sensitive_label", SENSITIVE_MESSAGE, { matched: hit });
        await execute(`UPDATE property_definitions SET label = ? WHERE id = ? AND workspace_id = ?`, [label, id, ctx.workspaceId]);
    }
    if (input.agent_writable !== undefined) {
        await execute(`UPDATE property_definitions SET agent_writable = ? WHERE id = ? AND workspace_id = ?`, [input.agent_writable ? 1 : 0, id, ctx.workspaceId]);
    }
    if (input.options !== undefined) {
        checkOptions(def.data_type, input.options);
        await writeOptions(ctx.workspaceId, id, input.options, def.options);
    }
    return getDefinition(ctx.workspaceId, id);
}

export async function deleteDefinition(ctx: CrmContext, id: string): Promise<void> {
    requireAdmin(ctx);
    const def = await getDefinition(ctx.workspaceId, id);
    if (def.is_system) throw new CrmError(403, "forbidden", "System properties cannot be deleted");
    await execute(`DELETE FROM property_values WHERE workspace_id = ? AND definition_id = ?`, [ctx.workspaceId, id]);
    await execute(`DELETE FROM property_options WHERE workspace_id = ? AND definition_id = ?`, [ctx.workspaceId, id]);
    await execute(`DELETE FROM property_definitions WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
}

// ------------------------------------------------------------------------------------------------------ values

export type ValueMap = Record<string, unknown>;

/** Property values for a page of objects: objectId -> { definitionId: value }. */
export async function loadValues(workspaceId: string, objectType: PropertyObjectType, objectIds: string[]): Promise<Map<string, ValueMap>> {
    const out = new Map<string, ValueMap>();
    if (objectIds.length === 0) return out;
    const rows = (await query(
        `SELECT pv.object_id, pv.definition_id, pv.value_text, pv.value_num, pv.value_date, pv.value_bool, pv.value_json, pd.data_type
       FROM property_values pv
       JOIN property_definitions pd ON pd.id = pv.definition_id AND pd.workspace_id = pv.workspace_id
       WHERE pv.workspace_id = ? AND pv.object_type = ? AND pv.object_id IN (${objectIds.map(() => "?").join(",")})`,
        [workspaceId, objectType, ...objectIds],
    )) as any[];
    for (const r of rows) {
        const map = out.get(r.object_id) ?? {};
        map[r.definition_id] = readStoredValue({ data_type: r.data_type }, r);
        out.set(r.object_id, map);
    }
    return out;
}

/**
 * Sets (or clears, with null) values on one object. Validates everything first so a bad value changes nothing, then
 * writes and records one property_changed event per property that actually changed.
 */
export async function setValues(
    ctx: CrmContext,
    objectType: PropertyObjectType,
    objectId: string,
    values: ValueMap,
    log?: { warn?: (...a: any[]) => void },
): Promise<{ changed: string[] }> {
    requireWrite(ctx);
    const defIds = Object.keys(values);
    if (defIds.length === 0) return { changed: [] };
    if (defIds.length > CRM_LIMITS.maxDefinitionsPerType) throw badRequest("Too many properties in one request");
    const defs = await listDefinitions(ctx.workspaceId, objectType);
    const byId = new Map(defs.map((d) => [d.id, d]));
    for (const id of defIds) if (!byId.has(id)) throw notFound("Property"); // foreign, missing or of another object type
    const members = defs.some((d) => d.data_type === "user" && id_in(defIds, d.id)) ? await memberIdSet(ctx.workspaceId) : undefined;

    const parsed = new Map<string, ReturnType<typeof validatePropertyValue>>();
    const errors: { field: string; message: string }[] = [];
    for (const id of defIds) {
        const def = byId.get(id)!;
        const res = validatePropertyValue(def, values[id], { optionIds: new Set(def.options.map((o) => o.id)), memberIds: members });
        parsed.set(id, res);
        if (!res.ok) errors.push({ field: def.label, message: res.message });
    }
    if (errors.length > 0) throw new CrmError(400, "invalid_request", errors.map((e) => `${e.field}: ${e.message}`).join("; "), { violations: errors });

    const before = (await loadValues(ctx.workspaceId, objectType, [objectId])).get(objectId) ?? {};
    const changed: string[] = [];
    for (const id of defIds) {
        const def = byId.get(id)!;
        const res = parsed.get(id)!;
        if (!res.ok) continue;
        const v = res.value;
        if (v.column === "clear") {
            await execute(`DELETE FROM property_values WHERE workspace_id = ? AND object_type = ? AND object_id = ? AND definition_id = ?`, [ctx.workspaceId, objectType, objectId, id]);
        } else {
            await execute(
                `INSERT INTO property_values (workspace_id, object_type, object_id, definition_id, value_text, value_num, value_date, value_bool, value_json, updated_by_type, updated_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', ?)
           ON DUPLICATE KEY UPDATE value_text = VALUES(value_text), value_num = VALUES(value_num), value_date = VALUES(value_date),
             value_bool = VALUES(value_bool), value_json = VALUES(value_json), updated_by_type = 'user', updated_by_id = VALUES(updated_by_id)`,
                [
                    ctx.workspaceId, objectType, objectId, id,
                    v.column === "text" ? v.text : null,
                    v.column === "num" ? v.num : null,
                    v.column === "date" ? v.date : null,
                    v.column === "bool" ? (v.bool ? 1 : 0) : null,
                    v.column === "json" ? JSON.stringify(v.json) : null,
                    ctx.userId,
                ],
            );
        }
        const after = v.column === "clear" ? null : v.column === "text" ? v.text : v.column === "num" ? v.num : v.column === "date" ? v.date : v.column === "bool" ? v.bool : v.json;
        const was = before[id] ?? null;
        if (JSON.stringify(was) === JSON.stringify(after)) continue;
        changed.push(id);
        await logCrmActivity(ctx, { type: objectType, id: objectId }, "property_changed", { property_id: id, key: def.key, label: def.label, before: was, after }, { log });
    }
    return { changed };
}

const id_in = (ids: string[], id: string) => ids.includes(id);

// ------------------------------------------------------------------------------------------------------ filters

export type PropertyFilter = { definition_id: string; op: string; value?: unknown };

const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
const OPTION_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

/**
 * SQL conditions (ANDed) and params for property filters on `alias`.id. Operators must fit the property's type; a
 * filter on a definition from another workspace answers the same 404 as a missing one.
 */
export async function propertyFilterSql(workspaceId: string, objectType: PropertyObjectType, alias: string, filters: PropertyFilter[]): Promise<{ conditions: string[]; params: (string | number)[] }> {
    const conditions: string[] = [];
    const params: (string | number)[] = [];
    if (filters.length === 0) return { conditions, params };
    const defs = new Map((await listDefinitions(workspaceId, objectType)).map((d) => [d.id, d]));
    for (const f of filters) {
        const def = defs.get(f.definition_id);
        if (!def) throw notFound("Property");
        if (!FILTER_OPS[def.data_type].includes(f.op)) throw badRequest(`"${f.op}" does not apply to ${def.label}`);
        const base = `pv.workspace_id = ? AND pv.object_type = ? AND pv.object_id = ${alias}.id AND pv.definition_id = ?`;
        const baseParams: (string | number)[] = [workspaceId, objectType, def.id];
        const exists = (cond: string, extra: (string | number)[] = []) => {
            conditions.push(`EXISTS (SELECT 1 FROM property_values pv WHERE ${base}${cond ? ` AND ${cond}` : ""})`);
            params.push(...baseParams, ...extra);
        };
        const missing = () => {
            conditions.push(`NOT EXISTS (SELECT 1 FROM property_values pv WHERE ${base})`);
            params.push(...baseParams);
        };
        const val = f.value;
        const str = () => {
            if (typeof val !== "string" || !val.trim()) throw badRequest(`A value is required for ${def.label}`);
            return val.trim();
        };
        const num = (v: unknown) => {
            if (typeof v !== "number" || !Number.isFinite(v)) throw badRequest(`A number is required for ${def.label}`);
            return v;
        };
        const day = (v: unknown) => {
            if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest(`A date (YYYY-MM-DD) is required for ${def.label}`);
            return v;
        };
        const ids = () => {
            const list = Array.isArray(val) ? val : typeof val === "string" ? [val] : [];
            if (list.length === 0 || list.length > 50 || list.some((x) => typeof x !== "string" || !OPTION_ID_RE.test(x))) throw badRequest(`Pick at least one option for ${def.label}`);
            return list as string[];
        };
        switch (f.op) {
            case "is_empty":
                missing();
                break;
            case "not_empty":
                exists("");
                break;
            case "contains":
                exists("pv.value_text LIKE ?", [`%${likeEscape(str())}%`]);
                break;
            case "eq":
                if (def.data_type === "number") exists("pv.value_num = ?", [num(val)]);
                else exists("pv.value_text = ?", [str()]);
                break;
            case "gt": exists("pv.value_num > ?", [num(val)]); break;
            case "gte": exists("pv.value_num >= ?", [num(val)]); break;
            case "lt": exists("pv.value_num < ?", [num(val)]); break;
            case "lte": exists("pv.value_num <= ?", [num(val)]); break;
            case "between": {
                const [a, b] = Array.isArray(val) ? val : [];
                if (def.data_type === "date") exists("pv.value_date BETWEEN ? AND ?", [day(a), day(b)]);
                else exists("pv.value_num BETWEEN ? AND ?", [num(a), num(b)]);
                break;
            }
            case "on": exists("pv.value_date = ?", [day(val)]); break;
            case "before": exists("pv.value_date < ?", [day(val)]); break;
            case "after": exists("pv.value_date > ?", [day(val)]); break;
            case "is_true": exists("pv.value_bool = 1"); break;
            case "is_false": exists("pv.value_bool = 0"); break;
            case "is": {
                const [one] = ids();
                exists("pv.value_text = ?", [one!]);
                break;
            }
            case "is_not": {
                const [one] = ids();
                conditions.push(`NOT EXISTS (SELECT 1 FROM property_values pv WHERE ${base} AND pv.value_text = ?)`);
                params.push(...baseParams, one!);
                break;
            }
            case "any_of": {
                const list = ids();
                exists(`pv.value_text IN (${list.map(() => "?").join(",")})`, list);
                break;
            }
            case "has_any": {
                const list = ids();
                exists(`(${list.map(() => "pv.value_json LIKE ?").join(" OR ")})`, list.map((i) => `%"${i}"%`));
                break;
            }
            case "has_all": {
                const list = ids();
                exists(list.map(() => "pv.value_json LIKE ?").join(" AND "), list.map((i) => `%"${i}"%`));
                break;
            }
            default:
                throw badRequest(`Unknown operator ${f.op}`);
        }
    }
    return { conditions, params };
}
