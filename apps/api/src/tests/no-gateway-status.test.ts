/**
 * Guard: the API never answers a client with 502 or 504.
 *
 * The API sits behind Cloudflare. For an origin 502 or 504 Cloudflare throws the JSON body away and shows its own HTML error page without CORS
 * headers, so the browser only reports "TypeError: Failed to fetch" and the friendly message we wrote never reaches the person (Cloudflare's docs
 * list 500, 501, 503 and 505 as the codes its Error Pages do not replace). Send 503 instead and keep the logical difference in the error `code`.
 *
 * This test scans the source for a 502 or 504 that is sent, thrown as an HTTP error or used as a status. If it fails, change the number to 503.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Files (relative to src) that may mention a 502 or 504, each with the reason. Must stay empty unless the status is never sent to a client. */
const ALLOW: Record<string, string> = {
    "plugins/error-handler.ts": "installGatewayStatusGuard compares the outgoing status with 502 and 504 in order to rewrite it to 503",
};

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return name === "tests" || name === "node_modules" ? [] : files(full);
        // data/ holds catalogues of numbers that are not statuses
        return /\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\./.test(name) && !full.includes(`${path.sep}data${path.sep}`) ? [full] : [];
    });
}

/** Lines that are only a comment are skipped: explaining why 502 is avoided is fine. */
const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);
const BAD = /\b50[24]\b/;

describe("no 502 or 504 is ever sent to a client", () => {
    it("the source has no 502 or 504 status", () => {
        const found: string[] = [];
        for (const file of files(SRC)) {
            readFileSync(file, "utf8").split("\n").forEach((line, i) => {
                if (isComment(line) || !BAD.test(line)) return;
                const rel = path.relative(SRC, file).split(path.sep).join("/");
                if (!(rel in ALLOW)) found.push(`${rel}:${i + 1}  ${line.trim().slice(0, 140)}`);
            });
        }
        expect(
            found,
            "The API must not answer 502 or 504: behind Cloudflare they are replaced by Cloudflare's own HTML error page (no JSON body, no CORS headers), so the browser only shows \"Failed to fetch\". " +
                "Send 503 with the same JSON body and keep the logical difference in the error code. Offending lines:\n" + found.join("\n"),
        ).toEqual([]);
    });

    it("every allow-list entry has a reason", () => {
        for (const [key, reason] of Object.entries(ALLOW)) expect(reason.trim().length, key).toBeGreaterThan(10);
    });
});
