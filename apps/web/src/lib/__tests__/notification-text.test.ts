import { describe, expect, it } from "vitest";
import { friendlyDates } from "@/lib/notification-text";

describe("friendlyDates", () => {
  it("rewrites the server's meeting time", () => {
    expect(friendlyDates("Meeting booked with Test Booker, Mon 2026-11-09 11:00 (America/New_York)")).toBe("Meeting booked with Test Booker, Mon, Nov 9 at 11:00 (America/New_York)");
  });
  it("handles a date without a weekday, ISO style and seconds", () => {
    expect(friendlyDates("Due 2026-12-02 09:30")).toBe("Due Dec 2 at 09:30");
    expect(friendlyDates("At 2026-01-05T08:15:00 sharp")).toBe("At Jan 5 at 08:15 sharp");
  });
  it("leaves text without a date, and impossible dates, alone", () => {
    expect(friendlyDates("1 reply has waited more than 24 hours")).toBe("1 reply has waited more than 24 hours");
    expect(friendlyDates("Code 2026-13-45 99:99")).toBe("Code 2026-13-45 99:99");
    expect(friendlyDates(null)).toBe("");
  });
});
