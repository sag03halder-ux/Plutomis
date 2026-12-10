import { describe, expect, it } from "vitest";
import { supportsAvailability } from "../services/calendar/config.js";

describe("supportsAvailability", () => {
    it("is false for Google's built-in calendars, whose free/busy Google does not share", () => {
        for (const id of [
            "en.indian#holiday@group.v.calendar.google.com",
            "addressbook#contacts@group.v.calendar.google.com",
            "e_2_en#weeknum@group.v.calendar.google.com",
        ]) expect(supportsAvailability(id)).toBe(false);
    });
    it("is true for a person's own and shared calendars", () => {
        for (const id of ["someone@gmail.com", "primary", "team@company.com", "c_1234abcd@group.calendar.google.com"]) expect(supportsAvailability(id)).toBe(true);
    });
});
