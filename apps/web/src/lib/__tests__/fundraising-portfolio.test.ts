import { describe, expect, it } from "vitest";
import type { OutreachFounder } from "@/lib/api/fundraising-portfolio-api";
import {
  FOUNDER_CSV_HEADER, SECTOR_LABELS, STAGE_LABELS, YEAR_NOT_STATED, compareFocus, csvCell, dealsText, founderCsvFilename, founderLinkList, foundersCsv, labelOf, percent, safeHref, topLine, yearLabel,
} from "../fundraising-portfolio";

const f = (name: string, linkedin_url: string | null, company = "Acme", year: number | null = 2024): OutreachFounder => ({ name, linkedin_url, company, year, fund_slug: "fund-a" });

describe("compareFocus", () => {
  const all = [{ key: "fintech", count: 6, share: 0.6 }, { key: "ai", count: 4, share: 0.4 }];
  const recent = [{ key: "ai", count: 2, share: 1 }];
  it("puts deal rows first, most deals first, and carries the recent share", () => {
    const rows = compareFocus(all, recent, [], SECTOR_LABELS);
    expect(rows.map((r) => r.key)).toEqual(["fintech", "ai"]);
    expect(rows[0]).toMatchObject({ label: "Fintech", count: 6, share: 0.6, recentShare: 0, recentCount: 0, stated: false });
    expect(rows[1]).toMatchObject({ recentShare: 1, recentCount: 2 });
  });
  it("marks stated keys and adds stated keys that have no deals after the others", () => {
    const rows = compareFocus(all, recent, ["AI", "edtech", " "], SECTOR_LABELS);
    expect(rows.map((r) => [r.key, r.stated, r.count])).toEqual([["fintech", false, 6], ["ai", true, 4], ["edtech", true, 0]]);
  });
  it("with no deals shows only the stated keys", () => {
    expect(compareFocus([], [], ["seed"], STAGE_LABELS).map((r) => r.label)).toEqual(["Seed"]);
    expect(compareFocus([], [], [], STAGE_LABELS)).toEqual([]);
  });
});

describe("labels and text", () => {
  it("falls back to a readable key for an unknown label", () => {
    expect(labelOf(SECTOR_LABELS, "space_tech")).toBe("space tech");
    expect(labelOf(STAGE_LABELS, "series_a")).toBe("Series A");
  });
  it("formats counts, percentages and the top line", () => {
    expect(dealsText(1)).toBe("1 deal");
    expect(dealsText(2)).toBe("2 deals");
    expect(percent(0.667)).toBe("67%");
    const focus = { deals: 10, sectors: [{ key: "fintech", count: 6, share: 0.6 }, { key: "ai", count: 4, share: 0.4 }], stages: [], unlabelled_sector: 0, unlabelled_stage: 10, from_year: null };
    expect(topLine(focus, "sectors", SECTOR_LABELS)).toBe("Fintech is the most common, 6 of 10 labelled deals (60%).");
    expect(topLine(focus, "stages", STAGE_LABELS)).toBeNull();
  });
});

describe("founder exports", () => {
  it("lists each LinkedIn link once and skips people without one", () => {
    const list = founderLinkList([f("A", "https://www.linkedin.com/in/a/"), f("B", null), f("A again", "https://www.linkedin.com/in/a/"), f("C", "https://www.linkedin.com/in/c/")]);
    expect(list).toBe("https://www.linkedin.com/in/a/\nhttps://www.linkedin.com/in/c/");
    expect(founderLinkList([f("B", null)])).toBe("");
    expect(founderLinkList([])).toBe("");
  });
  it("writes a CSV with a header, a blank cell for a missing link, and the fund name", () => {
    const csv = foundersCsv([f("Asha Rao", "https://www.linkedin.com/in/asha/", "Acme", 2025), f("Ben", null, "Beta", 2023)], "Fund A");
    expect(csv).toBe(`${FOUNDER_CSV_HEADER}\nAsha Rao,https://www.linkedin.com/in/asha/,Acme,2025,Fund A\nBen,,Beta,2023,Fund A\n`);
  });
  it("quotes commas, quotes and newlines, and neutralises spreadsheet formulas", () => {
    expect(csvCell('Acme, "Inc"')).toBe('"Acme, ""Inc"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell("+91 98")).toBe("'+91 98");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@sum")).toBe("'@sum");
    expect(csvCell(null)).toBe("");
    expect(csvCell(2024)).toBe("2024");
  });
  it("names the file from the fund slug and the date", () => {
    expect(founderCsvFilename("Kalaari Capital", new Date(Date.UTC(2026, 10, 6)))).toBe("kalaari-capital-portfolio-founders-2026-11-06.csv");
    expect(founderCsvFilename("///")).toMatch(/^fund-portfolio-founders-/);
  });
});

describe("years that are not stated", () => {
  it("labels them", () => {
    expect(yearLabel(2024)).toBe("2024");
    expect(yearLabel(null)).toBe("Year not stated");
    expect(YEAR_NOT_STATED).toBe("Year not stated");
  });
  it("leaves the year cell of the founders CSV blank", () => {
    expect(foundersCsv([f("Una", null, "Acme", null)], "Fund A")).toBe(`${FOUNDER_CSV_HEADER}\nUna,,Acme,,Fund A\n`);
  });
});

describe("safeHref", () => {
  it("only lets http(s) links through", () => {
    expect(safeHref("https://example.com/x")).toBe("https://example.com/x");
    expect(safeHref("http://example.com")).toBe("http://example.com");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,hi")).toBeNull();
    expect(safeHref("//evil.com")).toBeNull();
    expect(safeHref(null)).toBeNull();
    expect(safeHref(undefined)).toBeNull();
  });
});
