import { describe, expect, it } from "vitest";
import { buildInmailCandidateQuery, INMAIL_INBOX_TYPE, INMAIL_SKIP_STATUSES } from "../lib/inmail-candidates.js";

describe("buildInmailCandidateQuery", () => {
    it("has exactly one value for every placeholder (a mismatch is a SQL syntax error on every cron tick)", () => {
        const { sql, params } = buildInmailCandidateQuery("acc-1");
        expect(sql.split("?").length - 1).toBe(params.length);
    });

    it("binds the account first, then the skipped statuses, then the parked inbox type and the skipped statuses again", () => {
        const { params } = buildInmailCandidateQuery("acc-1");
        expect(params).toEqual(["acc-1", ...INMAIL_SKIP_STATUSES, INMAIL_INBOX_TYPE, ...INMAIL_SKIP_STATUSES]);
    });

    it("applies the skipped statuses to a lead parked for InMail too, not only to open profiles", () => {
        const { sql } = buildInmailCandidateQuery("acc-1");
        expect(sql).toMatch(/inbox_type = \? AND \(status IS NULL OR status NOT IN \(/);
    });

    it("adds a campaign scope after the base conditions, with its values last", () => {
        const scope = { sql: "(status IS NULL OR status <> ?) AND (campaign_id IN (?))", params: ["ignored", "camp-1"] };
        const { sql, params } = buildInmailCandidateQuery("acc-1", scope);
        expect(sql).toContain(`AND ${scope.sql}`);
        expect(sql.split("?").length - 1).toBe(params.length);
        expect(params.slice(-2)).toEqual(["ignored", "camp-1"]);
    });

    it("never offers a lead that already replied, was declined or was messaged", () => {
        for (const status of ["replied", "declined", "bounced", "messaged", "withdrawn", "completed", "accepted"]) {
            expect(INMAIL_SKIP_STATUSES).toContain(status);
        }
    });
});
