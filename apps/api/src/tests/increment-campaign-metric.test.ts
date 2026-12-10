/**
 * incrementCampaignMetric must not resolve an account from a campaign's
 * linkedin_account_ids JSON string.
 *
 * send-chat-message and send-inmail claim the account's daily slot atomically
 * (claimChatSlot / claimInmailSlot) and then call this helper with a
 * campaign_id and `account_id: undefined` to tick only the campaign side. If the
 * helper resolved an account from the campaign itself, every message and InMail
 * would be counted on the account twice and daily caps would trip at half volume.
 * An earlier revision of the cron fixes parsed the column here and did exactly that.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));

import { incrementCampaignMetric } from "../services/increment-campaign-metric.service.js";

const CAMPAIGN_ID = "3bf48b00-0000-4000-8000-000000000002";
const ACCOUNT_ID = "6fbf2d19-0000-4000-8000-000000000001";

function campaignRow(overrides: Record<string, unknown> = {}) {
    return {
        id: CAMPAIGN_ID,
        workspace_id: "aaaaaaaa-0000-4000-8000-000000000001",
        linkedin_account_id: null,
        linkedin_account_ids: JSON.stringify([ACCOUNT_ID]),
        messages_sent_count: 4,
        ...overrides,
    };
}

function accountWrites() {
    const reads = mocks.queryOne.mock.calls.filter(([sql]) => String(sql).includes("FROM linkedin_accounts"));
    const writes = mocks.execute.mock.calls.filter(([sql]) => String(sql).includes("UPDATE linkedin_accounts"));
    return { reads, writes };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM campaigns")) return campaignRow();
        if (sql.includes("FROM campaign_metrics")) return null;
        if (sql.includes("FROM linkedin_accounts")) return { daily_metrics: "{}" };
        return null;
    });
});

describe("incrementCampaignMetric account resolution", () => {
    it("ticks the campaign but not the account when account_id is undefined and the campaign lists one account", async () => {
        const result = await incrementCampaignMetric({}, {
            campaign_id: CAMPAIGN_ID,
            metric_name: "messages_sent",
            account_id: undefined,
        });

        expect(result.campaign_total_updated).toBe(true);
        expect(mocks.execute.mock.calls.some(([sql]) => String(sql).startsWith("UPDATE campaigns SET messages_sent_count"))).toBe(true);
        const { reads, writes } = accountWrites();
        expect(reads).toHaveLength(0);
        expect(writes).toHaveLength(0);
    });

    it("still ticks the account when the caller passes account_id", async () => {
        await incrementCampaignMetric({}, {
            campaign_id: CAMPAIGN_ID,
            metric_name: "messages_sent",
            account_id: ACCOUNT_ID,
        });

        const { writes } = accountWrites();
        expect(writes).toHaveLength(1);
        expect(writes[0][1]).toContain(ACCOUNT_ID);
    });
});
