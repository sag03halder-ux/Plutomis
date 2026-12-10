/**
 * Regression for the sender and lead tokens of an InMail (the {{Sender ...}} bug: the follow-up send read `linkedin_accounts.name`, a column that does not
 * exist, so every {{Sender ...}} token came out empty). The InMail path reads the right columns; this keeps it that way, with the REAL personaliser.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn(), getUnipileConfig: vi.fn(), incrementCampaignMetric: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: vi.fn(), execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: mocks.getUnipileConfig }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.incrementCampaignMetric }));

import { sendInMail } from "../services/send-inmail.service.js";

const ACCOUNT_ID = "6fbf2d19-0000-4000-8000-000000000001";
const LEAD_ID = "6a798f59-0000-4000-8000-000000000004";

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUnipileConfig.mockReturnValue({ apiKey: "k", apiUrl: "https://unipile.test" });
    mocks.incrementCampaignMetric.mockResolvedValue({ success: true });
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (sql.includes("SELECT daily_metrics FROM linkedin_accounts")) return { daily_metrics: "{}" };
        if (sql.includes("FROM linkedin_accounts")) {
            return {
                id: ACCOUNT_ID, account_id: "unipile-acc-1", account_name: "Priya Shah", first_name: "Priya", last_name: "Shah", occupation: "Founder", current_company: "Acme", location: "Pune",
                linkedin_account_type: "sales_navigator", is_premium: 1, weekly_inmail_limit: 100,
            };
        }
        if (sql.includes("SELECT * FROM leads")) {
            return { id: LEAD_ID, first_name: "Jordan", last_name: "Lee", name: "Jordan Lee", current_company: "Northwind", occupation: "Head of Sales", headline: "Head of Sales at Northwind", location: "Austin" };
        }
        if (sql.includes("SELECT id, status FROM leads")) return { id: LEAD_ID, status: "pending" };
        return null;
    });
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
});

describe("InMail personalisation", () => {
    it("fills the lead and sender tokens of the subject and the body", async () => {
        const fetchMock = vi.fn(async (_u: string, _i: any) => ({ ok: true, status: 201, text: async () => JSON.stringify({ chat_id: "c", message_id: "m" }) }));
        vi.stubGlobal("fetch", fetchMock);
        const out = await sendInMail(
            {},
            {
                profile_id: "ACoTest", account_id: ACCOUNT_ID, lead_id: LEAD_ID, campaign_id: "c1", subject: "{{first_name}} from {{Sender Current Company}}",
                message: "Hi {{first_name}} at {{company}}. I am {{Sender First Name}} {{Sender Last Name}} ({{Sender Occupation}}, {{Sender Location}}).",
            },
            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        );
        expect(out.success).toBe(true);
        const body = fetchMock.mock.calls[0]![1].body as URLSearchParams;
        expect(body.get("text")).toBe("Hi Jordan at Northwind. I am Priya Shah (Founder, Pune).");
        expect(body.get("subject")).toBe("Jordan from Acme");
        vi.unstubAllGlobals();
    });
});
