import { describe, expect, it } from "vitest";
import { csvCell, peopleToCsv } from "../people-export";

describe("csvCell", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell('Acme, "Inc"')).toBe('"Acme, ""Inc"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell(null)).toBe("");
  });
  it("defuses spreadsheet formulas", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("+1 555")).toBe("'+1 555");
  });
});

describe("peopleToCsv", () => {
  it("writes a header and one line per person with the owner name and the tags", () => {
    const rows = [{ id: "p1", full_name: "Ada Lovelace", headline: "Engineer", company: { id: "c", name: "Acme" }, company_name: null, primary_email: "ada@acme.com", location: "London", owner_user_id: "u1", tags: [{ id: "t1", name: "Hot" }, { id: "t2", name: "VIP" }], last_interaction_at: null, created_at: "2026-01-01T00:00:00Z" }] as any;
    const csv = peopleToCsv(rows, (id) => (id === "u1" ? "Maya" : ""));
    const [header, line] = csv.trim().split("\r\n");
    expect(header).toBe("Name,Headline,Company,Email,Location,Owner,Tags,Last activity,Added");
    expect(line).toBe("Ada Lovelace,Engineer,Acme,ada@acme.com,London,Maya,Hot; VIP,,2026-01-01T00:00:00Z");
  });
});
