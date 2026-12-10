import { describe, expect, it } from "vitest";
import { errorFingerprint, firstOwnFrame, normalizeErrorMessage, trimStack } from "../lib/error-fingerprint.js";

const stack = (...frames: string[]) => ["TypeError: boom", ...frames.map((f) => `    at ${f}`)].join("\n");
const own = "handler (/app/dist/routes/leads/index.js:41:19)";

describe("normalizeErrorMessage", () => {
    it("blanks ids, numbers and quoted values so the same bug reads the same every time", () => {
        expect(normalizeErrorMessage("Lead 5c1e8d6a-1111-4222-8333-944455556666 not found for workspace 42")).toBe("Lead <id> not found for workspace <n>");
        expect(normalizeErrorMessage(`Unknown column 'foo' in "bar"`)).toBe("Unknown column <value> in <value>");
        expect(normalizeErrorMessage("deadbeefdeadbeefdeadbeefdeadbeef failed")).toBe("<id> failed");
        expect(normalizeErrorMessage(undefined)).toBe("");
        expect(normalizeErrorMessage("x".repeat(900)).length).toBe(500);
    });
});

describe("firstOwnFrame", () => {
    it("skips node internals and dependencies and drops line and column numbers", () => {
        const s = stack("async Promise.all (index 0)", "Object.query (/app/node_modules/mysql2/index.js:10:5)", "node:internal/process/task_queues:95:5", own);
        expect(firstOwnFrame(s)).toBe("handler (/app/dist/routes/leads/index.js");
        expect(firstOwnFrame("no stack here")).toBe("");
        expect(firstOwnFrame(null)).toBe("");
    });
});

describe("errorFingerprint", () => {
    const where = { source: "http", method: "POST", route: "/api/v1/leads/:id" };
    it("is the same for the same bug on different records and different lines of the file", () => {
        const a = errorFingerprint({ name: "Error", message: "Lead 11 not found", stack: stack(own) }, where);
        const b = errorFingerprint({ name: "Error", message: "Lead 987 not found", stack: stack("handler (/app/dist/routes/leads/index.js:77:3)") }, where);
        expect(a).toBe(b);
        expect(a).toMatch(/^[0-9a-f]{40}$/);
    });
    it("differs by route, method, source, error kind, message and code location", () => {
        const base = errorFingerprint({ name: "Error", message: "x", stack: stack(own) }, where);
        expect(errorFingerprint({ name: "Error", message: "x", stack: stack(own) }, { ...where, route: "/api/v1/other" })).not.toBe(base);
        expect(errorFingerprint({ name: "Error", message: "x", stack: stack(own) }, { ...where, method: "GET" })).not.toBe(base);
        expect(errorFingerprint({ name: "Error", message: "x", stack: stack(own) }, { ...where, source: "job" })).not.toBe(base);
        expect(errorFingerprint({ name: "RangeError", message: "x", stack: stack(own) }, where)).not.toBe(base);
        expect(errorFingerprint({ name: "Error", message: "y", stack: stack(own) }, where)).not.toBe(base);
        expect(errorFingerprint({ name: "Error", message: "x", stack: stack("other (/app/dist/services/a.js:1:1)") }, where)).not.toBe(base);
    });
});

describe("trimStack", () => {
    it("keeps the first lines, blanks secrets of the usual shapes and returns null for nothing", () => {
        const long = ["Error: x", ...Array.from({ length: 40 }, (_, i) => `    at f${i} (/a.js:1:1)`)].join("\n");
        expect(trimStack(long)!.split("\n")).toHaveLength(12);
        expect(trimStack("Error: bad token=abc123def in call")).toContain("token=[redacted]");
        expect(trimStack('Error: {"apiKey":"sk-live-123"}')).not.toContain("sk-live-123");
        expect(trimStack("")).toBeNull();
        expect(trimStack(undefined)).toBeNull();
    });
});
