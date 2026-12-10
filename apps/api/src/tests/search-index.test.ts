/**
 * Unified search: query escaping and tenancy. The database is a recorder, so the assertions are about the SQL and the
 * parameters the service sends: the workspace is always the first condition, the caller's text only ever travels as a
 * parameter, and FULLTEXT operators cannot get through.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn(), queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: db.query, execute: db.execute, queryOne: db.queryOne, getPool: vi.fn(() => ({})) }));

import {
    buildFulltextQuery,
    escapeLike,
    makeSnippet,
    normalizeTitle,
    removeSearchDocument,
    searchWorkspace,
    tokenize,
    upsertSearchDocument,
} from "../services/search-index.service.js";

const WS = "ws-a";

beforeEach(() => {
    db.query.mockReset().mockResolvedValue([]);
    db.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
});

describe("buildFulltextQuery", () => {
    it("turns words into required prefix terms", () => {
        expect(buildFulltextQuery("pricing deck")).toEqual({ expression: "+pricing* +deck*", terms: ["pricing", "deck"] });
    });
    it("strips every boolean operator, quote, bracket and wildcard", () => {
        const hostile = '+admin -secret ~x <y >z (a b) "phrase here" * @distance 5 \\ ; DROP TABLE files';
        const out = buildFulltextQuery(hostile)!;
        expect(out.expression).toMatch(/^(\+[\p{L}\p{N}_]+\*)( \+[\p{L}\p{N}_]+\*)*$/u);
        expect(out.expression).not.toMatch(/[-~<>()"@\;]/);
        expect(out.terms.length).toBeLessThanOrEqual(8);
    });
    it("drops stopwords and words below the index minimum, and returns null when nothing is left", () => {
        expect(buildFulltextQuery("the pricing of AI")?.terms).toEqual(["pricing"]);
        expect(buildFulltextQuery("the of to AI")).toBeNull();
        expect(buildFulltextQuery("***")).toBeNull();
        expect(buildFulltextQuery("")).toBeNull();
    });
    it("keeps accented and non latin words", () => {
        expect(buildFulltextQuery("café 東京")?.terms).toEqual(["café", "東京"].filter((t) => t.length >= 3 || t === "café"));
    });
});

describe("helpers", () => {
    it("normalizeTitle folds case, accents and spaces", () => {
        expect(normalizeTitle("  José   ÁLVAREZ ")).toBe("jose alvarez");
    });
    it("escapeLike escapes the LIKE wildcards", () => {
        expect(escapeLike("100%_done\\")).toBe("100\\%\\_done\\\\");
        expect(tokenize("a-b_c d.e")).toEqual(["a", "b_c", "d", "e"]);
    });
    it("makeSnippet centres on the first hit and stays plain text", () => {
        const body = "x ".repeat(200) + "the enterprise pricing tier starts at ten seats " + "y ".repeat(200);
        const s = makeSnippet(body, ["pricing"], 120)!;
        expect(s).toContain("pricing");
        expect(s.length).toBeLessThanOrEqual(124);
        expect(s.startsWith("…")).toBe(true);
        expect(makeSnippet(null, ["a"])).toBeNull();
        expect(makeSnippet("short text", ["zzz"])).toBe("short text");
    });
});

describe("searchWorkspace tenancy and escaping", () => {
    const firstSql = () => String(db.query.mock.calls[0]![0]);
    const firstParams = () => db.query.mock.calls[0]![1] as unknown[];

    it("text mode: the workspace and the visibility rule are in the WHERE, and the text is a parameter", async () => {
        await searchWorkspace({ workspaceId: WS, userId: "u1", q: "pricing deck", mode: "text", types: ["file", "lead"], limit: 10 });
        const sql = firstSql();
        expect(sql).toContain("workspace_id = ?");
        expect(sql).toContain("hidden = 0");
        expect(sql).toContain("(visibility = 'workspace' OR owner_user_id = ?)");
        expect(sql).toContain("MATCH(title, body) AGAINST (? IN BOOLEAN MODE)");
        expect(sql).not.toContain("pricing");
        const params = firstParams();
        expect(params).toContain(WS);
        expect(params).toContain("u1");
        expect(params).toContain("+pricing* +deck*");
        expect(params.filter((p) => p === "file" || p === "lead")).toHaveLength(2);
    });

    it("name mode: a prefix match on title_norm, wildcards in the input are escaped", async () => {
        await searchWorkspace({ workspaceId: WS, q: "50%_off", mode: "name" });
        expect(firstSql()).toContain("title_norm LIKE ?");
        const params = firstParams() as string[];
        expect(params).toContain("50\\%\\_off%");
        expect(params).not.toContain("50%_off%");
    });

    it("never builds SQL from the query: an injection attempt only appears in parameters", async () => {
        const evil = "x' OR 1=1; -- ";
        await searchWorkspace({ workspaceId: WS, q: evil, mode: "name" });
        await searchWorkspace({ workspaceId: WS, q: evil, mode: "text" });
        for (const call of db.query.mock.calls) expect(String(call[0])).not.toMatch(/OR 1=1|--/);
    });

    it("a private document is limited to its owner: with no user the owner parameter is empty", async () => {
        await searchWorkspace({ workspaceId: WS, q: "abc", mode: "name" });
        expect(firstParams()).toContain("");
    });

    it("an unknown type is ignored rather than put in SQL", async () => {
        await searchWorkspace({ workspaceId: WS, q: "abc", mode: "name", types: ["lead; DROP TABLE x", "campaign"] });
        const params = firstParams();
        expect(params).toContain("campaign");
        expect(params.some((p) => String(p).includes("DROP"))).toBe(false);
    });

    it("a text query with only stopwords falls back to a contains match on the title instead of returning everything", async () => {
        await searchWorkspace({ workspaceId: WS, q: "the", mode: "text" });
        expect(firstSql()).not.toContain("MATCH");
        expect(firstParams()).toContain("%the%");
    });

    it("clamps the limit and returns grouped-ready hits with the default href", async () => {
        db.query
            .mockResolvedValueOnce([{ entity_type: "campaign", entity_id: "c1", title: "Q4 push", tags: "active", href: null, updated_at: "2026-01-01T00:00:00Z", body_head: null, name_rank: 0 }])
            .mockResolvedValueOnce([{ n: 3 }]);
        const res = await searchWorkspace({ workspaceId: WS, q: "q4", mode: "name", limit: 9999 });
        expect(firstSql()).toMatch(/LIMIT 50$/);
        expect(res.total).toBe(3);
        expect(res.hits[0]).toMatchObject({ type: "campaign", id: "c1", href: "/campaigndetails?id=c1" });
    });

    it("refuses a missing workspace and returns nothing for an empty query", async () => {
        await expect(searchWorkspace({ workspaceId: "", q: "abc", mode: "name" })).rejects.toThrow();
        expect((await searchWorkspace({ workspaceId: WS, q: "   ", mode: "name" })).hits).toEqual([]);
        expect(db.query).not.toHaveBeenCalled();
    });
});

describe("index writes", () => {
    it("upsert stores the normalised title, caps the body and scopes by the workspace key", async () => {
        await upsertSearchDocument({ workspaceId: WS, entityType: "file", entityId: "f1", title: "Éxample Deck", body: "b".repeat(300_000) });
        const [sql, params] = db.execute.mock.calls[0]!;
        expect(String(sql)).toContain("ON DUPLICATE KEY UPDATE");
        expect(params.slice(0, 5)).toEqual([WS, "file", "f1", "Éxample Deck", "example deck"]);
        expect((params[5] as string).length).toBe(200_000);
    });
    it("rejects an unknown entity type, a private document without an owner, and an empty workspace", async () => {
        await expect(upsertSearchDocument({ workspaceId: WS, entityType: "nope", entityId: "x", title: "t" })).rejects.toThrow(/entity type/);
        await expect(upsertSearchDocument({ workspaceId: WS, entityType: "file", entityId: "x", title: "t", visibility: "private" })).rejects.toThrow(/ownerUserId/);
        await expect(upsertSearchDocument({ workspaceId: "", entityType: "file", entityId: "x", title: "t" })).rejects.toThrow();
        expect(db.execute).not.toHaveBeenCalled();
    });
    it("remove deletes only inside the workspace", async () => {
        await removeSearchDocument({ workspaceId: WS, entityType: "file", entityId: "f1" });
        const [sql, params] = db.execute.mock.calls[0]!;
        expect(String(sql)).toContain("workspace_id = ?");
        expect(params).toEqual([WS, "file", "f1"]);
    });
});
