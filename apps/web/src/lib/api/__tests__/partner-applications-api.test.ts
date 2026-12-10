import { afterEach, describe, expect, it, vi } from "vitest";
import { PartnerApplicationError, partnerApplicationsApi } from "../partner-applications-api";

const input = { name: "A", email: "a@b.co", channel: "blog", promotion_plan: "a plan to promote", payout_method: "bank", accepted_terms: true, nickname: "" };
afterEach(() => vi.unstubAllGlobals());

describe("partnerApplicationsApi.submit", () => {
  it("posts JSON without cookies and resolves on success", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true, data: { status: "received" } }) });
    vi.stubGlobal("fetch", fetchMock);
    await expect(partnerApplicationsApi.submit(input)).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/referral-partner-applications$/);
    expect(init).toMatchObject({ method: "POST", credentials: "omit" });
  });
  it("carries the server's message and field, and has a clear message for 429 and for no connection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ success: false, error: { code: "invalid_application", message: "Bad email", field: "email" } }) }));
    await expect(partnerApplicationsApi.submit(input)).rejects.toMatchObject({ message: "Bad email", field: "email", status: 400 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => null }));
    await expect(partnerApplicationsApi.submit(input)).rejects.toThrow(/Too many attempts/);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(partnerApplicationsApi.submit(input)).rejects.toBeInstanceOf(PartnerApplicationError);
  });
});
