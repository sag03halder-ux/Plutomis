import { describe, expect, it } from "vitest";
import { RUN_STALE_AFTER_MS, runStatusKey, runSummary } from "@/components/lists/ImportHistory";

const NOW = Date.parse("2026-11-08T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("runStatusKey", () => {
  it("keeps a finished run's status", () => {
    expect(runStatusKey({ status: "completed", created_at: ago(5 * RUN_STALE_AFTER_MS) }, NOW)).toBe("completed");
    expect(runStatusKey({ status: "failed", created_at: ago(5 * RUN_STALE_AFTER_MS) }, NOW)).toBe("failed");
  });
  it("shows a recent started run as running", () => {
    expect(runStatusKey({ status: "started", created_at: ago(60_000) }, NOW)).toBe("started");
  });
  it("stops showing 'Running in the background' for a run that was never closed", () => {
    expect(runStatusKey({ status: "started", created_at: ago(RUN_STALE_AFTER_MS + 1000) }, NOW)).toBe("unknown");
  });
});

describe("runSummary", () => {
  const none = { created_count: null, duplicate_count: null, invalid_count: null };
  it("says the importer is working only while it is", () => {
    expect(runSummary({ ...none, status: "started" })).toMatch(/adds people as it finds them/);
    expect(runSummary({ ...none, status: "unknown" })).toMatch(/not recorded/);
  });
  it("prints the counts of a closed run", () => {
    expect(runSummary({ created_count: 37, duplicate_count: null, invalid_count: null, status: "completed" })).toBe("37 added");
  });
});
