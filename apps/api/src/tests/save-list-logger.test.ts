/**
 * Regression: "Save as list" returned 500 "this[writeSym] is not a function" in production. The service copied the request logger's methods onto a plain object
 * (a spread), and a pino logger's methods only work when called on the logger itself. The real pino logger must reach the importer untouched.
 */
import pino from "pino";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { usableLogger } from "../services/fundraising/save-list.service.js";

function capture() {
    const lines: string[] = [];
    const stream = new Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } });
    return { lines, logger: pino({ level: "info" }, stream) };
}

describe("usableLogger", () => {
    it("the old spread approach really breaks a pino logger (this is the production bug)", () => {
        const { logger } = capture();
        const broken: any = { info() {}, warn() {}, error() {}, ...logger };
        expect(() => broken.info("hello")).toThrow(/writeSym/);
    });

    it("hands a real pino logger through untouched, and logging works and is written", () => {
        const { logger, lines } = capture();
        const used = usableLogger(logger);
        expect(used).toBe(logger);
        expect(() => used.info("[IMPORT_CSV] Parsed 3 rows")).not.toThrow();
        expect(() => used.warn("w")).not.toThrow();
        expect(() => used.error("e")).not.toThrow();
        expect(lines.join("")).toContain("[IMPORT_CSV] Parsed 3 rows");
    });

    it("works with a child logger (what request.log is)", () => {
        const { logger } = capture();
        const child = logger.child({ reqId: "r1" });
        expect(() => usableLogger(child).info("x")).not.toThrow();
    });

    it("gives a silent stand-in when there is no logger, or one that is not a logger", () => {
        for (const bad of [undefined, null, {}, { info: 1 }]) {
            const used = usableLogger(bad as any);
            expect(() => { used.info("a"); used.warn("b"); used.error("c"); }).not.toThrow();
        }
    });
});
