import { describe, expect, it } from "vitest";
import { csvCell, daysSince, leadSummary, processStepLabel, relativeDays, statusLabel, toCsv } from "../lead-status";

describe("statusLabel", () => {
  it("shows friendly labels and never a raw enum", () => {
    expect(statusLabel("connection_sent")).toBe("Request sent");
    expect(statusLabel("accepted")).toBe("Connected");
    expect(statusLabel("some_new_status")).toBe("Some new status");
    expect(statusLabel(null)).toBe("Pending");
  });
});

describe("relativeDays", () => {
  const now = new Date("2026-10-30T12:00:00Z").getTime();
  it("describes how long ago something happened", () => {
    expect(daysSince("2026-10-30T01:00:00Z", now)).toBe(0);
    expect(relativeDays("2026-10-29T01:00:00Z", now)).toBe("yesterday");
    expect(relativeDays("2026-10-20T12:00:00Z", now)).toBe("10 days ago");
    expect(relativeDays("2026-08-25T12:00:00Z", now)).toBe("2 months ago");
    expect(relativeDays(null, now)).toBe("—");
    expect(relativeDays("garbage", now)).toBe("—");
  });
});

describe("CSV export", () => {
  it("escapes quotes, commas and line breaks", () => {
    expect(csvCell('Acme, "Inc"')).toBe('"Acme, ""Inc"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell(null)).toBe("");
  });
  it("neutralises spreadsheet formulas in lead-controlled text", () => {
    expect(csvCell("=HYPERLINK(\"http://evil\",\"x\")").startsWith("\"'=")).toBe(true);
    expect(csvCell("+1 555").startsWith("'+")).toBe(true);
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("-5")).toBe("'-5");
  });
  it("joins rows with CRLF", () => {
    expect(toCsv([["a", "b"], [1, "x,y"]])).toBe('a,b\r\n1,"x,y"');
  });
});

describe("leadSummary", () => {
  const now = new Date("2026-10-30T12:00:00Z").getTime();
  it("says plainly where a lead stands", () => {
    expect(leadSummary({ status: "replied", response_date: "2026-10-29T12:00:00Z" }, now)).toMatch(/replied yesterday/);
    expect(leadSummary({ status: "connection_sent", sent_date: "2026-10-28T12:00:00Z" }, now)).toMatch(/Waiting for them to accept/);
    expect(leadSummary({ status: "connection_sent", sent_date: "2026-10-10T12:00:00Z" }, now)).toMatch(/worth a message/);
    expect(leadSummary({ status: "failed", error_message: "Recently withdrawn" }, now)).toBe("Stopped: Recently withdrawn");
    expect(leadSummary({ status: "pending", process_step: "profile_view" }, now)).toBe("Waiting for its profile to be viewed");
  });
  it("never shows a raw process step", () => {
    expect(processStepLabel("follow_up_message")).toBe("In the follow-up messages");
    expect(processStepLabel("some_new_step")).toBe("some new step");
    expect(processStepLabel(null)).toBeNull();
  });
  it("never prints the no-date placeholder inside a sentence", () => {
    for (const status of ["replied", "messaged", "accepted", "connection_sent"]) {
      expect(leadSummary({ status }, now)).not.toMatch(/—/);
    }
    expect(leadSummary({ status: "connection_sent" }, now)).toBe("Request sent. Waiting for them to accept.");
    expect(leadSummary({ status: "replied" }, now)).toBe("They replied. Check the Messages tab and answer them.");
    expect(leadSummary({ status: "messaged" }, now)).toBe("A follow-up was sent. No reply yet.");
  });
});
