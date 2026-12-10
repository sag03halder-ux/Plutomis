import { describe, expect, it } from "vitest";
import { emptyPeopleCopy, formatSheetType, importPercent } from "../sheet-model";

describe("sheet-model", () => {
  it("names every type the way the Lists page does", () => {
    expect(formatSheetType("sales_navigator")).toBe("Sales Navigator");
    expect(formatSheetType("url_search")).toBe("LinkedIn URL search");
    expect(formatSheetType("post_engagers")).toBe("Post engagers");
    expect(formatSheetType("custom_list")).toBe("CSV or custom list");
    expect(formatSheetType("something_new")).toBe("Something new");
    expect(formatSheetType(null)).toBe("Unknown");
  });
  it("works out the import percentage as before, capped at 100, 100 when there is no target", () => {
    expect(importPercent(10, 40)).toBe(25);
    expect(importPercent(10, null)).toBe(10);
    expect(importPercent(500, 40)).toBe(100);
    expect(importPercent(null, 0)).toBe(0);
  });
  it("has an empty state for every kind of list", () => {
    for (const t of ["incoming_invitations", "sent_connection_requests", "existing_connections", "feed_automation", "custom_list", "icp_daily", "sales_navigator"]) {
      const c = emptyPeopleCopy(t);
      expect(c.title.length).toBeGreaterThan(0);
      expect(c.title + c.body + c.action).not.toMatch(/—/);
    }
  });
});
