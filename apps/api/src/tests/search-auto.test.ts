/**
 * mode=auto of the unified search: what SQL it sends (tenancy, escaping, accents), how name and text hits are merged
 * and ranked, and how leads that have a CRM person are left out. The database is a scripted recorder.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn(), queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: db.query, execute: db.execute, queryOne: db.queryOne, getPool: vi.fn(() => ({})) }));

import { personSnippet, queryFromInput, searchWorkspace, searchWorkspaceGrouped } from "../services/search-index.service.js";

const WS = "ws-a";
type Row = { type?: string; id: string; title: string; rank: number; score?: number; body?: string; updated?: string };
const row = (r: Row) => ({
    entity_type: r.type ?? "lead", entity_id: r.id, title: r.title, title_norm: r.title.toLowerCase(), tags: null, href: null,
    updated_at: r.updated ?? "2026-01-01T00:00:00Z", body_head: r.body ?? null, name_rank: r.rank, ft_score: r.score ?? 0,
});

/** Script: rows for the prefix select, rows for the FULLTEXT select, ids of linked leads, counts. */
function script(o: { prefix?: any[]; text?: any[]; linked?: string[] | ((ids: string[]) => string[]); meta?: any[]; counts?: Record<string, number> } = {}) {
    db.query.mockImplementation(async (sql: string, params: any[] = []) => {
        sql = sql.replace(/^SET STATEMENT [^F]*FOR /, "");
        if (sql.startsWith("SELECT l.id FROM leads l JOIN people p")) {
            const ids = params.slice(1) as string[];
            const linked = typeof o.linked === "function" ? o.linked(ids) : o.linked ?? [];
            return linked.filter((i) => ids.includes(i)).map((id) => ({ id }));
        }
        if (sql.includes("GROUP BY person_id")) return o.meta ?? [];
        if (sql.includes("GROUP BY entity_type")) return Object.entries(o.counts ?? {}).map(([entity_type, n]) => ({ entity_type, n }));
        if (sql.includes("AS ft_score")) return sql.includes("AGAINST (? IN BOOLEAN MODE) AS ft_score") ? o.text ?? [] : o.prefix ?? [];
        return [];
    });
}
const selects = () => db.query.mock.calls.map((c) => String(c[0])).filter((s) => s.includes("AS ft_score"));
const ftSelect = () => db.query.mock.calls.find((c) => String(c[0]).includes("AGAINST (? IN BOOLEAN MODE) AS ft_score"))!;
const prefixSelect = () => db.query.mock.calls.find((c) => String(c[0]).includes("0 AS ft_score"))!;

beforeEach(() => {
    db.query.mockReset();
    db.execute.mockReset();
    script();
});

describe("auto mode SQL: tenancy and escaping", () => {
    it("every select starts from the workspace, hides hidden and foreign-private rows, and takes the text as parameters", async () => {
        await searchWorkspaceGrouped({ workspaceId: WS, userId: "u1", q: "Head of Growth", types: ["person", "lead", "file"], perTypeLimit: 5 });
        expect(selects()).toHaveLength(2);
        for (const sql of selects()) {
            expect(sql).toContain("workspace_id = ?");
            expect(sql).toContain("hidden = 0");
            expect(sql).toContain("(visibility = 'workspace' OR owner_user_id = ?)");
            expect(sql).toContain("entity_type IN (?,?,?)");
            expect(sql).not.toMatch(/growth/i);
        }
        const [, params] = ftSelect();
        expect(params).toContain(WS);
        expect(params).toContain("u1");
        expect(params).toContain("+head* +growth*");
        // the join back to the display columns is bound to the same workspace
        expect(String(ftSelect()[0])).toMatch(/JOIN search_index s ON s\.workspace_id = \?/);
        expect((params as any[])[(params as any[]).length - 1]).toBe(WS);
    });
    it("operators, quotes and injection attempts never reach SQL; only [letters digits _] terms reach the FULLTEXT expression", async () => {
        const evil = '+admin -secret ~x <y >z (a b) "phrase here" * @distance 5 \\ ; DROP TABLE files\' OR 1=1 --';
        await searchWorkspace({ workspaceId: WS, q: evil, mode: "auto", limit: 5 });
        for (const sql of selects()) expect(sql).not.toMatch(/DROP|OR 1=1|admin|secret/);
        const expr = (ftSelect()[1] as any[]).find((p) => typeof p === "string" && p.startsWith("+") && p.endsWith("*"));
        expect(expr).toMatch(/^(\+[\p{L}\p{N}_]+\*)( \+[\p{L}\p{N}_]+\*)*$/u);
        // LIKE wildcards in the text are escaped
        await searchWorkspace({ workspaceId: WS, q: "50%_off", mode: "auto", limit: 5 });
        const last = db.query.mock.calls.filter((c) => String(c[0]).includes("0 AS ft_score")).pop()!;
        expect(last[1]).toContain("50\\%\\_off%");
        expect(last[1]).not.toContain("50%_off%");
    });
    it("accents: the query is folded for name matching and kept for FULLTEXT (the column collation matches both ways)", async () => {
        await searchWorkspace({ workspaceId: WS, q: "José Álvarez", mode: "auto", limit: 5 });
        const [, p] = prefixSelect();
        expect(p).toContain("jose alvarez");
        expect(p).toContain("jose alvarez%");
        expect((ftSelect()[1] as any[]).find((x) => typeof x === "string" && x.startsWith("+") && x.endsWith("*"))).toBe("+josé* +álvarez*");
    });
    it("stopwords or short words only: no FULLTEXT query, a plain name prefix and word-start match instead", async () => {
        await searchWorkspace({ workspaceId: WS, q: "the of", mode: "auto", limit: 5 });
        expect(selects().some((s) => s.includes("MATCH"))).toBe(false);
        const [sql, params] = prefixSelect();
        expect(String(sql)).toContain("(title_norm LIKE ? OR title_norm LIKE ?)");
        expect(params).toEqual(expect.arrayContaining(["the of%", "% the of%"]));
        db.query.mockClear();
        script();
        await searchWorkspace({ workspaceId: WS, q: "al", mode: "auto", limit: 5 });
        expect(selects()).toHaveLength(1);
    });
    it("an empty or unusable query returns nothing without touching the database; a missing workspace throws", async () => {
        expect((await searchWorkspace({ workspaceId: WS, q: "  ", mode: "auto" })).hits).toEqual([]);
        expect(await searchWorkspaceGrouped({ workspaceId: WS, q: "   ", types: ["lead"], perTypeLimit: 5 })).toEqual([]);
        expect(await searchWorkspaceGrouped({ workspaceId: WS, q: "abc", types: [], perTypeLimit: 5 })).toEqual([]);
        expect(db.query).not.toHaveBeenCalled();
        await expect(searchWorkspace({ workspaceId: "", q: "abc", mode: "auto" })).rejects.toThrow();
    });
    it("a pasted LinkedIn address is searched as its slug", async () => {
        expect(queryFromInput("https://www.linkedin.com/in/ada-lovelace-1a2b3c/?trk=x")).toBe("ada-lovelace-1a2b3c");
        expect(queryFromInput("linkedin.com/in/Ada-Lovelace")).toBe("ada-lovelace");
        expect(queryFromInput("ada@acme.io")).toBe("ada@acme.io");
        await searchWorkspace({ workspaceId: WS, q: "https://www.linkedin.com/in/ada-lovelace-1a2b3c/", mode: "auto", limit: 5 });
        expect((ftSelect()[1] as any[]).find((x) => typeof x === "string" && x.startsWith("+") && x.endsWith("*"))).toBe("+ada* +lovelace* +1a2b3c*");
    });
    it("a type the caller made up is ignored rather than put in SQL", async () => {
        await searchWorkspace({ workspaceId: WS, q: "abc", mode: "auto", types: ["lead; DROP TABLE x", "campaign"] });
        for (const c of db.query.mock.calls) expect((c[1] as any[]).some((p) => String(p).includes("DROP"))).toBe(false);
        expect(ftSelect()[1]).toContain("campaign");
    });
    it("a FULLTEXT query that runs out of time is dropped and the name hits still come back", async () => {
        db.query.mockImplementation(async (sql: string) => {
            if (sql.includes("AGAINST (? IN BOOLEAN MODE) AS ft_score") || (sql.includes("GROUP BY entity_type") && sql.includes("MATCH"))) throw Object.assign(new Error("Query execution was interrupted (max_statement_time exceeded)"), { errno: 1969 });
            if (sql.includes("0 AS ft_score")) return [row({ id: "l1", title: "Ada Lovelace", rank: 1 })];
            return [];
        });
        const out = await searchWorkspace({ workspaceId: WS, q: "ada", mode: "auto", limit: 5, types: ["lead"] });
        expect(out.hits.map((h) => h.id)).toEqual(["l1"]);
        db.query.mockImplementation(async (sql: string) => { if (sql.includes("AS ft_score")) throw new Error("boom"); return []; });
        await expect(searchWorkspace({ workspaceId: WS, q: "ada", mode: "auto", limit: 5 })).rejects.toThrow("boom");
    });
});

describe("auto mode ranking and merge", () => {
    it("exact name, then name prefix, then word-start, then text by relevance; a hit found twice appears once", async () => {
        script({
            prefix: [row({ id: "pre", title: "Adamson Pre", rank: 1 }), row({ id: "ex", title: "Ada", rank: 0 })],
            text: [
                row({ id: "t-low", title: "Zed", rank: 3, score: 1 }),
                row({ id: "t-high", title: "Quill", rank: 3, score: 9 }),
                row({ id: "word", title: "Lady Ada", rank: 2, score: 2 }),
                row({ id: "pre", title: "Adamson Pre", rank: 1, score: 5 }), // also a text hit: keeps its best rank, not listed twice
            ],
        });
        const out = await searchWorkspace({ workspaceId: WS, q: "ada", mode: "auto", limit: 10, types: ["lead"] });
        expect(out.hits.map((h) => h.id)).toEqual(["ex", "pre", "word", "t-high", "t-low"]);
        expect(out.hits.map((h) => h.score)).toEqual([...out.hits.map((h) => h.score)].sort((a, b) => b - a));
    });
    it("caps each group at the per type limit, in the order of the types asked for, and leaves empty groups out", async () => {
        script({
            prefix: [row({ type: "person", id: "p1", title: "Ada One", rank: 1 }), row({ type: "person", id: "p2", title: "Ada Two", rank: 1 }), row({ type: "person", id: "p3", title: "Ada Three", rank: 1 }), row({ type: "campaign", id: "c1", title: "Ada push", rank: 1 })],
            counts: { person: 40, campaign: 1 },
        });
        const groups = await searchWorkspaceGrouped({ workspaceId: WS, q: "ada", types: ["person", "lead", "campaign"], perTypeLimit: 2 });
        expect(groups.map((g) => g.type)).toEqual(["person", "campaign"]);
        expect(groups[0]!.hits).toHaveLength(2);
        expect(groups[0]!.total).toBe(40);
        expect(groups[1]!.total).toBe(1);
        // the window is per type, capped in SQL too
        expect(String(prefixSelect()[0])).toContain("ROW_NUMBER() OVER (PARTITION BY r.entity_type");
        expect(String(prefixSelect()[0])).toContain("IF(x.entity_type = 'lead', 2, 2)");
    });
    it("a flat search returns the best hits across types by rank", async () => {
        script({ prefix: [row({ type: "campaign", id: "c1", title: "Ada push", rank: 1 }), row({ type: "person", id: "p1", title: "Ada", rank: 0 })] });
        const out = await searchWorkspace({ workspaceId: WS, q: "ada", mode: "auto", limit: 1 });
        expect(out.hits.map((h) => h.id)).toEqual(["p1"]);
        expect(String(prefixSelect()[0])).toMatch(/ORDER BY name_rank, title_norm, updated_at DESC LIMIT \d+/);
    });
    it("lead and person hits get a subtitle of headline and company, plus the part that matched when it is further on", async () => {
        script({ text: [row({ id: "l1", title: "Ada Lovelace", rank: 3, score: 3, body: "Founder | Acme | Paris | ada@acme.io | ada-lovelace-1a2b3c" })] });
        const out = await searchWorkspace({ workspaceId: WS, q: "ada@acme.io", mode: "auto", limit: 5, types: ["lead"] });
        expect(out.hits[0]!.snippet).toBe("Founder · Acme");
        const byEmail = await searchWorkspace({ workspaceId: WS, q: "lovelace", mode: "auto", limit: 5, types: ["lead"] });
        expect(byEmail.hits[0]!.snippet).toBe("Founder · Acme · ada-lovelace-1a2b3c");
        expect(personSnippet("Head of Growth | Nimbus | Berlin", ["head"])).toBe("Head of Growth · Nimbus");
        expect(personSnippet("Founder at Acme | Acme | Paris", ["acme"])).toBe("Founder at Acme");
        expect(personSnippet(null, ["x"])).toBeNull();
    });
});

describe("people and leads: one human, one result", () => {
    const leadRows = (n: number) => Array.from({ length: n }, (_, i) => row({ id: `l${i}`, title: `Ada ${String(i).padStart(2, "0")}`, rank: 1 }));

    it("a lead that has a person is left out and the person stays; a lead without one stays", async () => {
        script({
            prefix: [row({ type: "person", id: "p1", title: "Ada Lovelace", rank: 1 }), row({ id: "l1", title: "Ada Lovelace", rank: 1 }), row({ id: "l2", title: "Ada Solo", rank: 1 })],
            linked: ["l1"],
        });
        const groups = await searchWorkspaceGrouped({ workspaceId: WS, q: "ada", types: ["person", "lead"], perTypeLimit: 5 });
        expect(groups.find((g) => g.type === "person")!.hits.map((h) => h.id)).toEqual(["p1"]);
        expect(groups.find((g) => g.type === "lead")!.hits.map((h) => h.id)).toEqual(["l2"]);
        // the link check is scoped to the workspace and only asks about the rows being returned
        const link = db.query.mock.calls.find((c) => String(c[0]).startsWith("SELECT l.id FROM leads l JOIN people p"))!;
        expect(String(link[0])).toContain("p.workspace_id = l.workspace_id");
        expect(String(link[0])).toContain("l.workspace_id = ?");
        expect(link[1]).toEqual([WS, "l1", "l2"]);
    });
    it("when every fetched lead is linked and more exist, the window is widened until the group is full", async () => {
        let fetches = 0;
        db.query.mockImplementation(async (sql: string, params: any[] = []) => {
            if (sql.startsWith("SELECT l.id FROM leads l JOIN people p")) return (params.slice(1) as string[]).filter((id) => Number(id.slice(1)) < 5).map((id) => ({ id })); // l0..l4 are linked
            if (sql.includes("GROUP BY")) return [];
            if (sql.includes("0 AS ft_score")) {
                fetches++;
                const cap = Number(/IF\(x\.entity_type = 'lead', (\d+),/.exec(sql)![1]);
                return leadRows(Math.min(cap, 100));
            }
            return [];
        });
        const groups = await searchWorkspaceGrouped({ workspaceId: WS, q: "ada", types: ["person", "lead"], perTypeLimit: 5 });
        expect(fetches).toBe(2); // 5 rows were all linked (window 5), then 20 rows (window 20): 15 left
        expect(groups[0]!.type).toBe("lead");
        expect(groups[0]!.hits.map((h) => h.id)).toEqual(["l5", "l6", "l7", "l8", "l9"]);
    });
    it("when a search covers leads but not people, every lead is listed and nothing is checked", async () => {
        script({ prefix: leadRows(2), linked: ["l0", "l1"] });
        const out = await searchWorkspace({ workspaceId: WS, q: "ada", mode: "auto", limit: 5, types: ["lead"] });
        expect(out.hits).toHaveLength(2);
        expect(db.query.mock.calls.some((c) => String(c[0]).startsWith("SELECT l.id FROM leads l JOIN people p"))).toBe(false);
        // the caller can also switch it on or off explicitly
        db.query.mockClear();
        script({ prefix: leadRows(2), linked: ["l0"] });
        const hidden = await searchWorkspace({ workspaceId: WS, q: "ada", mode: "auto", limit: 5, types: ["lead"], hideLinkedLeads: true });
        expect(hidden.hits.map((h) => h.id)).toEqual(["l1"]);
    });
    it("the lead total is exact when the fetch reached the end of the matches, and the raw (upper bound) match count otherwise; no per-row subquery runs", async () => {
        script({ prefix: leadRows(3), counts: { lead: 3 } });
        const few = await searchWorkspaceGrouped({ workspaceId: WS, q: "ada", types: ["person", "lead"], perTypeLimit: 5 });
        expect(few[0]!.total).toBe(3);
        db.query.mockClear();
        script({ prefix: leadRows(100), linked: ["l0"], counts: { lead: 5000 } });
        const many = await searchWorkspaceGrouped({ workspaceId: WS, q: "ada", types: ["person", "lead"], perTypeLimit: 5 });
        expect(many[0]!.total).toBe(5000);
        expect(db.query.mock.calls.some((c) => String(c[0]).includes("EXISTS"))).toBe(false);
    });
    it("person hits carry how many campaigns and leads they are in", async () => {
        script({ prefix: [row({ type: "person", id: "p1", title: "Ada", rank: 0 }), row({ type: "person", id: "p2", title: "Adam", rank: 1 })], meta: [{ person_id: "p1", campaigns: 2, leads: 3 }] });
        const groups = await searchWorkspaceGrouped({ workspaceId: WS, q: "ada", types: ["person"], perTypeLimit: 5 });
        expect(groups[0]!.hits.map((h) => h.meta)).toEqual([{ campaigns: 2, leads: 3 }, { campaigns: 0, leads: 0 }]);
        const call = db.query.mock.calls.find((c) => String(c[0]).includes("GROUP BY person_id"))!;
        expect(call[1]).toEqual([WS, "p1", "p2"]);
    });
});

describe("name and text modes keep working", () => {
    it("name mode still returns prefix and word-start matches, and drops linked leads from the page", async () => {
        db.query.mockImplementation(async (sql: string, params: any[] = []) => {
            if (sql.startsWith("SELECT l.id FROM leads l JOIN people p")) return params.slice(1).includes("l1") ? [{ id: "l1" }] : [];
            if (sql.startsWith("SELECT COUNT(*)")) return [{ n: 2 }];
            if (sql.includes("name_rank")) return [{ entity_type: "lead", entity_id: "l1", title: "Ada", tags: null, href: null, updated_at: null, body_head: null, name_rank: 0 }, { entity_type: "lead", entity_id: "l2", title: "Ada B", tags: null, href: null, updated_at: null, body_head: null, name_rank: 1 }];
            return [];
        });
        const out = await searchWorkspace({ workspaceId: WS, q: "ada", mode: "name", limit: 5 });
        expect(out.mode).toBe("name");
        expect(out.hits.map((h) => h.id)).toEqual(["l2"]);
    });
    it("text mode on files only (the Files page) never runs the link check", async () => {
        db.query.mockResolvedValue([]);
        await searchWorkspace({ workspaceId: WS, q: "pricing deck", mode: "text", types: ["file"], limit: 20 });
        expect(db.query.mock.calls.some((c) => String(c[0]).includes("JOIN people"))).toBe(false);
        expect(String(db.query.mock.calls[0]![0])).toContain("MATCH(title, body) AGAINST (? IN BOOLEAN MODE)");
    });
});
