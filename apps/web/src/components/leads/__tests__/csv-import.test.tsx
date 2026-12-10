// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installDomStubs } from "./setup";

const h = vi.hoisted(() => ({ previewImport: vi.fn(), importCsv: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: { previewImport: h.previewImport, importCsv: h.importCsv } }));

import CsvImportTab from "../CsvImportTab";

installDomStubs();
afterEach(cleanup);

const CSV = "profile_url,name,headline,company\nhttps://linkedin.com/in/jane,Jane Smith,PM,Microsoft\nhttps://linkedin.com/in/joe,Joe Bloggs,CTO,Acme\n";
const csvFile = (text = CSV, name = "people.csv") => new File([text], name, { type: "text/csv" });

const preview = (over: Record<string, unknown> = {}) => ({
  total: 2,
  new_count: 2,
  duplicate_in_list: 0,
  duplicate_in_file: 0,
  invalid: 0,
  missing_name: 0,
  in_other_lists: 0,
  other_list_rows: [],
  other_lists: [],
  lead_sheet: { id: "s1", name: "Sheet", lead_count: 0 },
  rejected: [],
  rejected_truncated: false,
  sample: [{ index: 0, name: "Jane Smith", headline: "PM", company: "Microsoft", profile_url: "x" }],
  gate: { running: [], paused: [], requires_confirmation: false },
  ...over,
});

function fileInput(container: HTMLElement) {
  return container.querySelector('input[type="file"]') as HTMLInputElement;
}

async function upload(container: HTMLElement, f: File) {
  fireEvent.change(fileInput(container), { target: { files: [f] } });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.previewImport.mockResolvedValue({ data: preview(), error: null });
  h.importCsv.mockResolvedValue({ data: { success: true, created_count: 2, skipped_count: 0, duplicate_count: 0, invalid_count: 0, import_run_id: "run-1" }, error: null });
});

describe("CsvImportTab", () => {
  it("starts on the file step and says what the file needs", () => {
    render(<CsvImportTab leadSheetId="s1" />);
    expect(screen.getByRole("button", { name: "Choose a CSV file" })).toBeTruthy();
    expect(screen.getByText(/A header row, a LinkedIn profile URL for each person and a name/)).toBeTruthy();
  });

  it("refuses a file that is not a CSV", async () => {
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, new File(["x"], "people.xlsx"));
    expect(await screen.findByText("Please choose a CSV file.")).toBeTruthy();
  });

  it("refuses a file with only a header row", async () => {
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile("profile_url,name\n"));
    expect(await screen.findByText("This file has no people in it, only a header row.")).toBeTruthy();
  });

  it("maps the columns by name and lets the person continue", async () => {
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile());
    expect(await screen.findByText("people.csv")).toBeTruthy();
    expect(screen.getByText("2 rows, 0.00 MB")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Check the file/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText("First rows of your file")).toBeTruthy();
    expect(screen.getAllByText("Jane Smith").length).toBeGreaterThan(0);
  });

  it("blocks the check while a required column is unmapped", async () => {
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile("a,b\nhttps://linkedin.com/in/x,Name\n"));
    await screen.findByText("people.csv");
    expect((screen.getByRole("button", { name: /Check the file/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Choose them below\./)).toBeTruthy();
  });

  it("runs the dry run with the canonical rows and shows what will happen", async () => {
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile());
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    await waitFor(() => expect(h.previewImport).toHaveBeenCalledTimes(1));
    const arg = h.previewImport.mock.calls[0][0];
    expect(arg.lead_sheet_id).toBe("s1");
    expect(arg.rows).toHaveLength(2);
    expect(arg.rows[0]).toMatchObject({ profile_url: "https://linkedin.com/in/jane", name: "Jane Smith" });
    expect(await screen.findByText("new people")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add 2 people" })).toBeTruthy();
    expect(h.importCsv).not.toHaveBeenCalled(); // nothing is added by the check
  });

  it("adds the rows, then shows the result and calls back", async () => {
    const onLeadsImported = vi.fn();
    const onViewPeople = vi.fn();
    const { container } = render(<CsvImportTab leadSheetId="s1" onLeadsImported={onLeadsImported} onViewPeople={onViewPeople} />);
    await upload(container, csvFile());
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Add 2 people" }));
    await waitFor(() => expect(h.importCsv).toHaveBeenCalledTimes(1));
    const arg = h.importCsv.mock.calls[0][0];
    expect(arg.lead_sheet_id).toBe("s1");
    expect(arg.file_name).toBe("people.csv");
    expect(arg.rows).toHaveLength(2);
    expect(typeof arg.import_run_id).toBe("string");
    expect(await screen.findByText("2 people added")).toBeTruthy();
    expect(screen.getByText("Every row was added.")).toBeTruthy();
    expect(onLeadsImported).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "View people" }));
    expect(onViewPeople).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Import another file" }));
    expect(screen.getByRole("button", { name: "Choose a CSV file" })).toBeTruthy();
  });

  it("says nobody was added when every part of the import fails", async () => {
    h.importCsv.mockResolvedValue({ data: null, error: { message: "Server is busy" } });
    const onLeadsImported = vi.fn();
    const { container } = render(<CsvImportTab leadSheetId="s1" onLeadsImported={onLeadsImported} />);
    await upload(container, csvFile());
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Add 2 people" }));
    expect(await screen.findByText("Nobody was added")).toBeTruthy();
    expect(screen.getByText("Server is busy")).toBeTruthy();
    expect(onLeadsImported).not.toHaveBeenCalled();
  });

  it("shows a failed check and lets the person try again", async () => {
    h.previewImport.mockResolvedValueOnce({ data: null, error: { message: "Timed out" } });
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile());
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    expect(await screen.findByText("Timed out")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Add 2 people" })).toBeTruthy();
  });

  it("skips rejected rows and people in other lists, and sends only the rest", async () => {
    h.previewImport.mockResolvedValue({
      data: preview({ total: 3, invalid: 1, rejected: [{ index: 0, reason: "missing_url" }], in_other_lists: 1, other_list_rows: [1], other_lists: [{ id: "o", name: "Other", count: 1 }] }),
      error: null,
    });
    const text = CSV + "https://linkedin.com/in/amy,Amy Ray,CEO,Zed\n";
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile(text));
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    const add = await screen.findByRole("button", { name: "Add 1 person" });
    expect(screen.getByText(/already in another list/)).toBeTruthy();
    await userEvent.click(add);
    await waitFor(() => expect(h.importCsv).toHaveBeenCalled());
    const rows = h.importCsv.mock.calls[0][0].rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Amy Ray");
  });

  it("adds people from other lists when the box is unticked", async () => {
    h.previewImport.mockResolvedValue({ data: preview({ in_other_lists: 1, other_list_rows: [1], other_lists: [{ id: "o", name: "Other", count: 1 }] }), error: null });
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile());
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    expect(await screen.findByRole("button", { name: "Add 1 person" })).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: /Leave these out/ }));
    expect(screen.getByRole("button", { name: "Add 2 people" })).toBeTruthy();
  });

  it("asks for a confirmation when a running campaign uses the list", async () => {
    h.previewImport.mockResolvedValue({ data: preview({ gate: { running: [{ id: "c", name: "Q1 push", status: "active" }], paused: [], requires_confirmation: true } }), error: null });
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile());
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    const add = (await screen.findByRole("button", { name: "Add 2 people" })) as HTMLButtonElement;
    expect(screen.getByText("This list feeds a running campaign")).toBeTruthy();
    expect(add.disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: /I understand/ }));
    expect(add.disabled).toBe(false);
  });

  it("splits a large file into chunks with one import run id", async () => {
    const lines = Array.from({ length: 1200 }, (_, i) => `https://linkedin.com/in/p${i},Person ${i},H,C`).join("\n");
    h.previewImport.mockResolvedValue({ data: preview({ total: 1200 }), error: null });
    const { container } = render(<CsvImportTab leadSheetId="s1" />);
    await upload(container, csvFile(`profile_url,name,headline,company\n${lines}\n`));
    await userEvent.click(await screen.findByRole("button", { name: /Check the file/ }));
    await userEvent.click(await screen.findByRole("button", { name: /Add 1,200 people/ }));
    await waitFor(() => expect(h.importCsv).toHaveBeenCalledTimes(3));
    const ids = new Set(h.importCsv.mock.calls.map((c) => c[0].import_run_id));
    expect(ids.size).toBe(1);
    expect(h.importCsv.mock.calls.map((c) => c[0].rows.length)).toEqual([500, 500, 200]);
  });
});
