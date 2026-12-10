/**
 * Search index writers for docs, tasks and CRM people and companies, and the reconcile job's handling of them.
 * Each writer re-reads the row inside its workspace; none of them may ever throw into the user's save.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: db.query, queryOne: db.queryOne, execute: db.execute, getPool: vi.fn(() => ({})) }));

import { indexCompany, indexDoc, indexPerson, indexTask } from "../services/search-sources.service.js";
import { reconcileSearchIndex } from "../services/search-index.service.js";

const WS = "ws-a";
const log = { warn: vi.fn() };
const upserts = () => db.execute.mock.calls.filter((c) => String(c[0]).startsWith("INSERT INTO search_index"));
const removes = () => db.execute.mock.calls.filter((c) => String(c[0]).startsWith("DELETE FROM search_index"));

beforeEach(() => {
    db.query.mockReset().mockResolvedValue([]);
    db.queryOne.mockReset();
    db.execute.mockReset().mockResolvedValue({ affectedRows: 0 });
    log.warn.mockReset();
});

describe("indexDoc", () => {
    const doc = { title: "ICP notes", content_md: "Mid-market SaaS, 50-200 seats", visibility: "workspace", created_by: "u1", archived_at: null, deleted_at: null };
    it("indexes title and markdown body, scoped by the workspace in the lookup", async () => {
        db.queryOne.mockResolvedValue(doc);
        await indexDoc(WS, "d1");
        expect(db.queryOne.mock.calls[0]![1]).toEqual(["d1", WS]);
        const [, p] = upserts()[0]!;
        expect(p.slice(0, 5)).toEqual([WS, "doc", "d1", "ICP notes", "icp notes"]);
        expect(p[5]).toContain("Mid-market SaaS");
        expect(p[7]).toBe("workspace");
        expect(p[8]).toBeNull(); // no owner for a workspace doc
        expect(p[10]).toBe("/docs/d1");
    });
    it("a private doc is indexed private with its creator as the owner", async () => {
        db.queryOne.mockResolvedValue({ ...doc, visibility: "private", created_by: "u9" });
        await indexDoc(WS, "d1");
        const p = upserts()[0]![1];
        expect([p[7], p[8]]).toEqual(["private", "u9"]);
    });
    it("an archived doc is kept but hidden", async () => {
        db.queryOne.mockResolvedValue({ ...doc, archived_at: "2026-01-01" });
        await indexDoc(WS, "d1");
        const p = upserts()[0]![1];
        expect(p[9]).toBe(1);
        expect(p[6]).toBe("archived");
    });
    it("a deleted or foreign (not found in the workspace) doc is removed from the index", async () => {
        db.queryOne.mockResolvedValue({ ...doc, deleted_at: "2026-01-01" });
        await indexDoc(WS, "d1");
        db.queryOne.mockResolvedValue(null);
        await indexDoc(WS, "d2");
        expect(upserts()).toHaveLength(0);
        expect(removes().map((c) => c[1])).toEqual([[WS, "doc", "d1"], [WS, "doc", "d2"]]);
    });
});

describe("indexTask, indexPerson, indexCompany", () => {
    it("task: title, description and status as the tag", async () => {
        db.queryOne.mockResolvedValue({ title: "Send the deck", description_md: "to Acme", status: "todo", deleted_at: null });
        await indexTask(WS, "t1");
        const p = upserts()[0]![1];
        expect([p[1], p[3], p[5], p[6], p[10]]).toEqual(["task", "Send the deck", "to Acme", "todo", "/tasks?task=t1"]);
        db.queryOne.mockResolvedValue({ title: "x", description_md: "", status: "done", deleted_at: "2026-01-01" });
        await indexTask(WS, "t1");
        expect(removes()).toHaveLength(1);
    });
    it("person: searchable by name, headline, company and email; hidden and merged people are hidden", async () => {
        db.queryOne.mockResolvedValue({ full_name: "Ada Lovelace", headline: "Engineer", company_name: "Analytical", location: null, primary_email: "ada@x.com", profile_url: "https://www.linkedin.com/in/ada-lovelace-1a2b3c/?trk=x", hidden: 0, merged_into: null });
        await indexPerson(WS, "p1");
        let p = upserts()[0]![1];
        expect([p[1], p[3], p[5], p[9], p[10]]).toEqual(["person", "Ada Lovelace", "Engineer | Analytical | ada@x.com | ada-lovelace-1a2b3c", 0, "/crm/people/p1"]);
        db.queryOne.mockResolvedValue({ full_name: "Ada L", headline: null, company_name: null, location: null, primary_email: null, hidden: 0, merged_into: "p2" });
        await indexPerson(WS, "p3");
        p = upserts()[1]![1];
        expect(p[9]).toBe(1);
        db.queryOne.mockResolvedValue({ full_name: "Secret", hidden: 1, merged_into: null });
        await indexPerson(WS, "p4");
        expect(upserts()[2]![1][9]).toBe(1);
    });
    it("company: name, domain, website, industry; hidden flag", async () => {
        db.queryOne.mockResolvedValue({ name: "Initech", domain: "initech.com", website: null, industry: "Software", hidden: 0 });
        await indexCompany(WS, "c1");
        const p = upserts()[0]![1];
        expect([p[1], p[3], p[5], p[9], p[10]]).toEqual(["company", "Initech", "initech.com Software", 0, "/crm/companies/c1"]);
    });
    it("never throws: a failing lookup or write is logged, and a missing table is just skipped", async () => {
        db.queryOne.mockRejectedValue(new Error("Table 'docs' doesn't exist"));
        await expect(indexDoc(WS, "d1", log)).resolves.toBeUndefined();
        db.queryOne.mockResolvedValue({ title: "t", description_md: "", status: "todo", deleted_at: null });
        db.execute.mockRejectedValue(new Error("db down"));
        await expect(indexTask(WS, "t1", log)).resolves.toBeUndefined();
        expect(log.warn).toHaveBeenCalledTimes(2);
    });
});

describe("reconcile covers the new sources", () => {
    it("runs an upsert and a prune for docs, tasks, people and companies, with the live rules in SQL", async () => {
        db.query.mockResolvedValue([]);
        const stats = await reconcileSearchIndex();
        for (const t of ["doc", "task", "person", "company"]) expect(stats[t], t).toEqual({ upserted: true, pruned: 0 });
        const sql = db.execute.mock.calls.map((c) => String(c[0]));
        const docs = sql.find((s) => s.includes("FROM docs t"))!;
        expect(docs).toContain("t.deleted_at IS NULL");
        expect(docs).toContain("t.visibility");
        expect(docs).toContain("IF(t.visibility = 'private', t.created_by, NULL)");
        expect(sql.find((s) => s.includes("FROM tasks t"))).toContain("t.deleted_at IS NULL");
        expect(sql.find((s) => s.includes("FROM people t"))).toContain("t.merged_into IS NOT NULL");
        // pruning keeps only live rows of the same workspace
        const prune = sql.find((s) => s.startsWith("DELETE FROM search_index") && s.includes("FROM docs t"))!;
        expect(prune).toContain("t.workspace_id = search_index.workspace_id");
        expect(prune).toContain("t.deleted_at IS NULL");
    });
    it("a feature whose table does not exist yet is skipped and the rest still reconciles", async () => {
        db.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM docs")) throw Object.assign(new Error("no such table"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
            return [];
        });
        const stats = await reconcileSearchIndex();
        expect(stats.doc).toBeUndefined();
        expect(stats.lead).toBeTruthy();
        expect(stats.person).toBeTruthy();
    });
});
