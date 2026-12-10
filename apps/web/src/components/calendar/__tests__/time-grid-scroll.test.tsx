// @vitest-environment jsdom
/** The week grid opens an hour before the working day; the hour label on that line must not sit under the sticky day header. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { HOUR_LABEL_CLEARANCE_PX, HOUR_PX, TimeGrid } from "@/components/calendar/TimeGrid";
import { gridScrollTarget } from "@/lib/calendar-view";

afterEach(cleanup);

const mount = (workStartMin: number | null) =>
  render(<TimeGrid dates={["2026-11-09", "2026-11-10"]} today="2026-11-09" tz="UTC" nowMs={Date.parse("2026-11-09T10:00:00Z")} bookings={[]} busy={null} nameOfType={() => "Intro"} onOpen={() => {}} workStartMin={workStartMin} />);

describe("TimeGrid opening position", () => {
  it("opens a little above the hour line, by the clearance, not exactly on it (was: first hour label half hidden)", () => {
    const { getByRole } = mount(9 * 60);
    const scroller = getByRole("region", { name: "Week schedule" });
    expect(scroller.scrollTop).toBe((gridScrollTarget(9 * 60) / 60) * HOUR_PX - HOUR_LABEL_CLEARANCE_PX);
    expect(HOUR_LABEL_CLEARANCE_PX).toBeGreaterThanOrEqual(8);
  });
  it("never scrolls to a negative position when the day starts at midnight", () => {
    const { getByRole } = mount(0);
    expect(getByRole("region", { name: "Week schedule" }).scrollTop).toBe(0);
  });
});
