import { describe, expect, it } from "vitest";
import { DOC_MAX_BYTES, DOC_WARN_BYTES, docSizeLevel, formatBytes } from "../docs/size";

describe("document size guidance", () => {
  it("formats sizes for the header menu", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(312 * 1024)).toBe("312 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatBytes(DOC_MAX_BYTES)).toBe("2.0 MB");
  });
  it("warns from 500 KB and again near the 2 MB cap", () => {
    expect(docSizeLevel(DOC_WARN_BYTES - 1)).toBe("ok");
    expect(docSizeLevel(DOC_WARN_BYTES)).toBe("large");
    expect(docSizeLevel(DOC_MAX_BYTES * 0.9 - 1)).toBe("large");
    expect(docSizeLevel(DOC_MAX_BYTES * 0.9)).toBe("near_limit");
    expect(docSizeLevel(DOC_MAX_BYTES)).toBe("near_limit");
  });
});
