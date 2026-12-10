import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listCalendarConnections, isCalendarUnavailable } from "../api/calendar-api";
import { ApiError } from "../api/http";
import { bookingApi } from "../api/booking-api";
import { forgetCalendarConnectorOff, isCalendarConnectorKnownOff, rememberCalendarConnectorOff, shouldFetchGoogleBusy } from "../api/calendar-mode";

const disabled = () => new Response(JSON.stringify({ success: false, error: { code: "calendar_disabled", message: "Google Calendar is not enabled on this server yet." } }), { status: 503, headers: { "Content-Type": "application/json" } });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

describe("calendar connector memory", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    forgetCalendarConnectorOff();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    forgetCalendarConnectorOff();
  });

  it("asks once, then answers local mode without a request, for connections and for busy time", async () => {
    fetchMock.mockImplementation(async () => disabled());
    const first = await listCalendarConnections().catch((e) => e);
    expect(isCalendarUnavailable(first)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isCalendarConnectorKnownOff()).toBe(true);

    const again = await listCalendarConnections().catch((e) => e);
    expect(isCalendarUnavailable(again)).toBe(true);
    expect(again.code).toBe("calendar_disabled");
    expect(await bookingApi.externalBusy("2026-11-01T00:00:00Z", "2026-11-08T00:00:00Z")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("the busy time call alone also teaches the session, and the connections call then needs no request", async () => {
    fetchMock.mockImplementation(async () => disabled());
    expect(await bookingApi.externalBusy("2026-11-01T00:00:00Z", "2026-11-08T00:00:00Z")).toBeNull();
    expect(await bookingApi.externalBusy("2026-11-08T00:00:00Z", "2026-11-15T00:00:00Z")).toBeNull();
    await expect(listCalendarConnections()).rejects.toMatchObject({ status: 503, code: "calendar_disabled" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("survives a reload (sessionStorage) and forgets after half an hour", () => {
    rememberCalendarConnectorOff(1_000);
    expect(isCalendarConnectorKnownOff(1_000 + 29 * 60_000)).toBe(true);
    expect(isCalendarConnectorKnownOff(1_000 + 31 * 60_000)).toBe(false);
  });

  it("does not remember other failures: a real outage is retried", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: false, error: { code: "boom", message: "x" } }), { status: 500 }));
    await expect(listCalendarConnections()).rejects.toMatchObject({ status: 500 });
    expect(isCalendarConnectorKnownOff()).toBe(false);
    fetchMock.mockResolvedValueOnce(ok({ data: { connections: [] } }));
    expect(await listCalendarConnections()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("when the page asks Google for busy time", () => {
  beforeEach(() => forgetCalendarConnectorOff());
  afterEach(() => forgetCalendarConnectorOff());

  it("waits for the connection list, then asks only when a Google calendar is connected", () => {
    expect(shouldFetchGoogleBusy({ isPending: true, isError: false })).toBe(false);
    expect(shouldFetchGoogleBusy({ isPending: false, isError: false, data: [] })).toBe(false); // local mode: nothing connected
    expect(shouldFetchGoogleBusy({ isPending: false, isError: false, data: [{ status: "revoked" }] })).toBe(false);
    expect(shouldFetchGoogleBusy({ isPending: false, isError: false, data: [{ status: "active" }] })).toBe(true);
  });

  it("never asks when the connection list failed or the session knows the connector is off", () => {
    expect(shouldFetchGoogleBusy({ isPending: false, isError: true })).toBe(false);
    rememberCalendarConnectorOff();
    expect(shouldFetchGoogleBusy({ isPending: false, isError: false, data: [{ status: "active" }] })).toBe(false);
  });

  it("treats a missing migration like a switched-off connector (a 503 that retrying never changes)", () => {
    const e = new ApiError("Calendar connections need database migration 45.", 503, "migration_missing");
    expect(isCalendarUnavailable(e)).toBe(true);
  });
});
