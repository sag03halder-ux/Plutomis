import { beforeEach, describe, expect, it, vi } from "vitest";

const listPage = vi.fn();
vi.mock("../../lib/api", () => ({
  templatesApi: {},
  campaignsApi: {},
  accountsApi: {},
  leadsApi: { listPage: (...a: unknown[]) => listPage(...a) },
}));

describe("Lead.filter (message editor sample leads)", () => {
  beforeEach(() => {
    vi.resetModules();
    listPage.mockReset();
    listPage.mockResolvedValue({ data: { leads: [{ id: "1", first_name: "Ann" }], total: 1, statusCounts: {} }, error: null });
  });

  it("asks for the 10 leads the editor wants, not 1,000, and not full records", async () => {
    const { Lead } = await import("../../api/entities");
    const leads = await Lead.filter({ workspace_id: "ws-1", campaign_id: "c1" }, "-$createdAt", 10);
    expect(leads).toHaveLength(1);
    const params = listPage.mock.calls[0][0];
    expect(params.limit).toBe(10);
    expect(params.workspaceId).toBe("ws-1");
    expect(params.fullRecords).toBeUndefined(); // list columns only
  });

  it("caps an absurd request and defaults when none is given", async () => {
    const { Lead } = await import("../../api/entities");
    await Lead.filter({ workspace_id: "ws-1" }, "-x", 5000);
    expect(listPage.mock.calls[0][0].limit).toBe(25);
    await Lead.filter({ workspace_id: "ws-2" });
    expect(listPage.mock.calls[1][0].limit).toBe(10);
  });

  it("shares ONE request between all the editors on a page", async () => {
    const { Lead } = await import("../../api/entities");
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => Lead.filter({ workspace_id: "ws-1" }, "-x", 10)));
    expect(listPage).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.length === 1)).toBe(true);
  });

  it("does not remember an empty or failed result", async () => {
    listPage.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    const { Lead } = await import("../../api/entities");
    expect(await Lead.filter({ workspace_id: "ws-1" })).toEqual([]);
    await Promise.resolve();
    await Lead.filter({ workspace_id: "ws-1" });
    expect(listPage).toHaveBeenCalledTimes(2);
  });
});
