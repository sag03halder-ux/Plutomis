import { describe, expect, it } from "vitest";
import { storedResponse } from "../services/calendar/sync/booking-link.js";

describe("storedResponse", () => {
    it("keeps the three answers Google gives", () => {
        expect(storedResponse("accepted")).toBe("accepted");
        expect(storedResponse("declined")).toBe("declined");
        expect(storedResponse("tentative")).toBe("tentative");
    });
    it("treats needsAction and anything unknown as no answer yet", () => {
        expect(storedResponse("needsAction")).toBe("needs_action");
        expect(storedResponse("something-new")).toBe("needs_action");
    });
    it("is null when there is no answer to store", () => {
        expect(storedResponse(null)).toBeNull();
        expect(storedResponse(undefined)).toBeNull();
        expect(storedResponse("")).toBeNull();
    });
});
