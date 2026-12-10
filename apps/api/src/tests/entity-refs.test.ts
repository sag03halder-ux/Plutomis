import { describe, expect, it } from "vitest";
import {
    ENTITY_TYPES,
    isEntityType,
    isValidEntityId,
    parseRefs,
    replaceRefs,
    serializeRef,
    uniqueRefs,
} from "@plutomis/shared-constants";

describe("ENTITY_TYPES", () => {
    it("has unique snake_case names and includes the platform types", () => {
        expect(new Set(ENTITY_TYPES).size).toBe(ENTITY_TYPES.length);
        for (const t of ENTITY_TYPES) expect(t).toMatch(/^[a-z]+(_[a-z]+)*$/);
        for (const t of ["person", "company", "lead", "campaign", "task", "doc", "canvas", "file", "conversation", "email_message", "call", "post", "proposal", "user"]) {
            expect(isEntityType(t)).toBe(true);
        }
    });
    it("rejects unknown values", () => {
        expect(isEntityType("nope")).toBe(false);
        expect(isEntityType(undefined)).toBe(false);
        expect(isEntityType("Person")).toBe(false);
    });
});

describe("reference grammar", () => {
    it("serializes to [Label](gp:type/id)", () => {
        expect(serializeRef({ type: "person", id: "6f1c-22", label: "Anna Schmidt" })).toBe("[Anna Schmidt](gp:person/6f1c-22)");
    });

    it("round-trips labels with brackets, backslashes and unicode", () => {
        for (const label of ["A [B] C", "back\\slash", "Zoë 山田", "", "ends with \\"]) {
            const text = `see ${serializeRef({ type: "lead", id: "abc", label })} now`;
            const [ref] = parseRefs(text);
            expect(ref.label).toBe(label);
            expect(ref.type).toBe("lead");
            expect(text.slice(ref.start, ref.end)).toBe(ref.raw);
        }
    });

    it("flattens newlines in a label so one reference stays on one line", () => {
        expect(serializeRef({ type: "task", id: "t1", label: "a\nb" })).toBe("[a b](gp:task/t1)");
    });

    it("refuses to serialize an unknown type or an unsafe id", () => {
        expect(() => serializeRef({ type: "bogus" as any, id: "x", label: "L" })).toThrow();
        for (const id of ["", "a b", "a)b", "a/b", "x".repeat(129), "a\nb"]) {
            expect(() => serializeRef({ type: "lead", id, label: "L" })).toThrow();
        }
        expect(isValidEntityId("acct1:chat_9.x~y-z")).toBe(true);
    });

    it("parses several references in order with offsets", () => {
        const text = "Ask [Ann](gp:person/p1) about [Acme](gp:company/c1), then [Ann](gp:person/p1) again.";
        const refs = parseRefs(text);
        expect(refs.map((r) => `${r.type}/${r.id}`)).toEqual(["person/p1", "company/c1", "person/p1"]);
        expect(refs[1].start).toBe(text.indexOf("[Acme]"));
    });

    it("leaves unknown types, bad ids and ordinary links alone", () => {
        expect(parseRefs("[x](gp:bogus/1)")).toEqual([]);
        expect(parseRefs("[x](gp:person/a b)")).toEqual([]);
        expect(parseRefs("[x](https://example.com/person/1)")).toEqual([]);
        expect(parseRefs("[x](gp:person/)")).toEqual([]);
        expect(parseRefs("")).toEqual([]);
        expect(parseRefs(undefined as any)).toEqual([]);
    });

    it("cannot be broken out of by a crafted label", () => {
        const text = serializeRef({ type: "lead", id: "a1", label: "x](gp:user/admin) [y" });
        const refs = parseRefs(text);
        expect(refs).toHaveLength(1);
        expect(refs[0]).toMatchObject({ type: "lead", id: "a1", label: "x](gp:user/admin) [y" });
    });

    it("uniqueRefs dedupes by type and id, keeping the first label", () => {
        const text = "[One](gp:person/p1) [Two](gp:person/p1) [Co](gp:company/p1)";
        expect(uniqueRefs(text)).toEqual([
            { type: "person", id: "p1", label: "One" },
            { type: "company", id: "p1", label: "Co" },
        ]);
    });

    it("replaceRefs swaps each reference for rendered text and keeps the rest", () => {
        const out = replaceRefs("Hi [Ann](gp:person/p1), meet [Acme](gp:company/c1).", (r) => `<${r.type}:${r.label}>`);
        expect(out).toBe("Hi <person:Ann>, meet <company:Acme>.");
        expect(replaceRefs("no refs", () => "X")).toBe("no refs");
    });
});
