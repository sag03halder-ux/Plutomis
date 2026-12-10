/**
 * Real-database check that DATETIME values are written and read as UTC whatever time zone the Node process runs in (the pool in
 * packages/db sets timezone "Z"). With the old "local" default, a Date inside the repeated hour of a daylight saving change (here Berlin,
 * 25 Oct 2026 02:30 happens twice) could not be read back, and event differences computed by the database came out an hour off.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11. It creates and drops one scratch table.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

describe.skipIf(!URL_)("DATETIME values are UTC whatever TZ the process has", () => {
    let execute: any, query: any, closePool: any;
    const previousTz = process.env.TZ;
    beforeAll(async () => {
        process.env.TZ = "Europe/Berlin"; // Node re-reads TZ when it is assigned
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        await execute("CREATE TABLE IF NOT EXISTS tz_probe (id INT PRIMARY KEY, at DATETIME(3) NOT NULL)");
        await execute("DELETE FROM tz_probe");
    });
    afterAll(async () => {
        await execute("DROP TABLE IF EXISTS tz_probe");
        await closePool?.();
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
    });

    it("stores the UTC wall time and reads back the same instant, including both 02:30 of the Berlin clock change", async () => {
        const instants = ["2026-10-25T00:30:00.000Z", "2026-10-25T01:30:00.000Z", "2026-03-29T01:30:00.000Z", "2026-07-01T12:00:00.123Z"];
        for (const [i, iso] of instants.entries()) await execute("INSERT INTO tz_probe (id, at) VALUES (?, ?)", [i, new Date(iso)]);
        const raw = await query("SELECT id, DATE_FORMAT(at, '%Y-%m-%d %H:%i:%s.%f') AS s FROM tz_probe ORDER BY id");
        expect(raw.map((r: any) => r.s.slice(0, 23))).toEqual(["2026-10-25 00:30:00.000", "2026-10-25 01:30:00.000", "2026-03-29 01:30:00.000", "2026-07-01 12:00:00.123"]);
        const back = await query("SELECT id, at FROM tz_probe ORDER BY id");
        expect(back.map((r: any) => (r.at as Date).toISOString())).toEqual(instants);
        // a difference computed by the database equals the difference of the instants (the two Berlin 02:30 are an hour apart)
        const [d] = await query("SELECT TIMESTAMPDIFF(SECOND, (SELECT at FROM tz_probe WHERE id = 0), (SELECT at FROM tz_probe WHERE id = 1)) AS s");
        expect(Number(d.s)).toBe(3600);
    });
});
