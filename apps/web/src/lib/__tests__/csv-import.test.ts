import { describe, expect, it } from "vitest";
import { chunk, detectColumnMapping, detectDelimiter, mappingProblem, originalDataRows, parseCsv, rejectedRowsCsv, toCanonicalRows } from "../csv-import";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, quoted newlines and CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","he said ""hi"""\n"line\nbreak",z')).toEqual([["a", "b"], ["x, y", 'he said "hi"'], ["line\nbreak", "z"]]);
  });
  it("detects tabs and semicolons from the header line", () => {
    expect(detectDelimiter("a\tb\tc\n1,2,3")).toBe("\t");
    expect(detectDelimiter("a;b;c\n")).toBe(";");
    expect(detectDelimiter('"a,b";c\n')).toBe(";");
  });
});

describe("column mapping", () => {
  it("matches exact headers first and keeps first and last name off the full-name field", () => {
    const m = detectColumnMapping(["First Name", "Last Name", "LinkedIn URL", "Company Name", "Job Title"]);
    expect(m).toMatchObject({ profile_url: "LinkedIn URL", first_name: "First Name", last_name: "Last Name", headline: "Job Title" });
    expect(m.name).toBeUndefined();
    expect(mappingProblem(m, [])).toBeNull();
  });
  it("says what is missing", () => {
    expect(mappingProblem({ name: "Name" }, ["Name"])).toContain("profile URL");
    expect(mappingProblem({ profile_url: "url" }, ["url"])).toContain("name column");
  });
});

describe("canonical rows", () => {
  const all = parseCsv("Full,Link,Role\nAda,https://linkedin.com/in/ada,Eng\n,,\nBo,https://linkedin.com/in/bo,PM");
  it("re-keys by the chosen mapping and drops blank lines", () => {
    expect(toCanonicalRows(all, { name: "Full", profile_url: "Link", headline: "Role" })).toEqual([
      { name: "Ada", profile_url: "https://linkedin.com/in/ada", headline: "Eng" },
      { name: "Bo", profile_url: "https://linkedin.com/in/bo", headline: "PM" },
    ]);
    expect(originalDataRows(all)).toHaveLength(2);
  });
  it("sends first and last name instead of a full name when both are mapped", () => {
    const rows = toCanonicalRows([["F", "L", "N", "U"], ["A", "B", "AB", "u"]], { first_name: "F", last_name: "L", name: "N", profile_url: "U" });
    expect(rows[0]).toEqual({ first_name: "A", last_name: "B", profile_url: "u" });
  });
});

describe("rejected rows download", () => {
  it("puts the reason first and quotes what needs it", () => {
    const csv = rejectedRowsCsv(["Name", "URL"], [["Ada, Countess", "x"], ["Bo", ""]], [{ index: 0, reason: "not_linkedin_profile" }, { index: 1, reason: "missing_url" }, { index: 9, reason: "missing_url" }]);
    expect(csv.split("\n")).toEqual(["Why,Name,URL", 'Not a LinkedIn profile URL,"Ada, Countess",x', "No profile URL,Bo,"]);
  });
  it("chunks", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
