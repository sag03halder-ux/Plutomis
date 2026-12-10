// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AccountPicker, AudienceRail, FilterGroup, ImportProgress, InlineNotice, OptionGrid, ProfileRow, ResultsPanel, SourcePanel, ValueChip } from "..";
import { Download } from "lucide-react";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

describe("ValueChip", () => {
  it("names its tone and removes", async () => {
    const onRemove = vi.fn();
    render(<ValueChip label="Acme" tone="exclude" onRemove={onRemove} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Exclude: Acme" }));
    expect(onRemove).toHaveBeenCalledOnce();
  });
  it("flips include and exclude from its menu", async () => {
    const onToggle = vi.fn();
    render(<ValueChip label="Acme" tone="include" onToggleTone={onToggle} onRemove={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Options for Include: Acme" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Change to Exclude/ }));
    expect(onToggle).toHaveBeenCalledOnce();
  });
  it("has no buttons when disabled", () => {
    render(<ValueChip label="Acme" onRemove={() => {}} disabled />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("FilterGroup", () => {
  it("shows its count, opens and clears", async () => {
    const onClear = vi.fn();
    render(<FilterGroup title="Company" count={2} onClear={onClear}><p>inside</p></FilterGroup>);
    expect(screen.queryByText("inside")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^Company/ }));
    expect(screen.getByText("inside")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear Company" }));
    expect(onClear).toHaveBeenCalledOnce();
  });
  it("has no Clear when nothing is set", () => {
    render(<FilterGroup title="Company" count={0} onClear={() => {}}><p>x</p></FilterGroup>);
    expect(screen.queryByRole("button", { name: "Clear Company" })).toBeNull();
  });
});

describe("OptionGrid", () => {
  it("is a labelled checkbox group", async () => {
    const onToggle = vi.fn();
    render(<OptionGrid legend="Headcount" idPrefix="hc" options={[{ value: "1-10", label: "1-10" }, { value: "11-50", label: "11-50" }]} value={["1-10"]} onToggle={onToggle} />);
    expect(screen.getByRole("group", { name: "Headcount" })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "1-10" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("checkbox", { name: "11-50" }));
    expect(onToggle).toHaveBeenCalledWith("11-50", true);
  });
});

describe("AudienceRail", () => {
  it("says not searched yet, never a zero", () => {
    render(<AudienceRail state="idle" />);
    expect(screen.getByText("Not searched yet")).toBeTruthy();
    expect(screen.getByText("No filters set yet.")).toBeTruthy();
  });
  it("lists filters and clears them", async () => {
    const clear = vi.fn();
    const rm = vi.fn();
    render(<AudienceRail state="ready" total={1200} loaded={50} filters={[{ id: "a", label: "Company: Acme", tone: "include", onRemove: rm }]} onClearAll={clear}><button>Import</button></AudienceRail>);
    expect(screen.getByText("1,200")).toBeTruthy();
    expect(screen.getByText("1 filter")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await userEvent.click(screen.getByRole("button", { name: /Remove Include: Company: Acme/ }));
    expect(clear).toHaveBeenCalledOnce();
    expect(rm).toHaveBeenCalledOnce();
  });
});

describe("ResultsPanel and ProfileRow", () => {
  it("selects rows, shows the selection bar and loads more", async () => {
    const toggle = vi.fn();
    const loadMore = vi.fn();
    const clear = vi.fn();
    render(
      <ResultsPanel shown={2} total={40} selectedCount={1} allSelected={false} onToggleAll={() => {}} onClearSelection={clear} hasMore onLoadMore={loadMore} selectionActions={<button>Import 1</button>}>
        <ProfileRow id="p1" profile={{ name: "Ada Lovelace", headline: "Engineer", network_distance: "DISTANCE_2" }} checked onToggle={toggle} />
        <ProfileRow id="p2" profile={{ name: "Grace Hopper" }} checked={false} onToggle={toggle} />
      </ResultsPanel>,
    );
    expect(screen.getAllByText("Showing 2 of 40").length).toBeGreaterThan(0);
    expect(screen.getByText("2nd")).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Grace Hopper" }));
    expect(toggle).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "Load more results" }));
    expect(loadMore).toHaveBeenCalledOnce();
    const bar = screen.getByRole("region", { name: "Selection" });
    expect(within(bar).getByText("1 selected")).toBeTruthy();
    await userEvent.click(within(bar).getByRole("button", { name: /Clear/ }));
    expect(clear).toHaveBeenCalledOnce();
  });
  it("shows a skeleton while loading and an empty state with no rows", () => {
    const { rerender } = render(<ResultsPanel loading shown={0} selectedCount={0} allSelected={false} onToggleAll={() => {}} onClearSelection={() => {}}>{null}</ResultsPanel>);
    expect(screen.getByLabelText("Loading results")).toBeTruthy();
    rerender(<ResultsPanel empty emptyTitle="No people found" shown={0} selectedCount={0} allSelected={false} onToggleAll={() => {}} onClearSelection={() => {}}>{null}</ResultsPanel>);
    expect(screen.getByText("No people found")).toBeTruthy();
  });
});

describe("InlineNotice", () => {
  it("announces errors and can be dismissed", async () => {
    const dismiss = vi.fn();
    render(<InlineNotice tone="danger" title="Search failed" onDismiss={dismiss}>Try again</InlineNotice>);
    expect(screen.getByRole("alert").textContent).toContain("Search failed");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss message" }));
    expect(dismiss).toHaveBeenCalled();
  });
});

describe("ImportProgress", () => {
  it("shows a real percentage and a labelled bar", () => {
    render(<ImportProgress state="in_progress" imported={30} target={120} />);
    const bar = screen.getByRole("progressbar", { name: "Import progress" });
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByText("30 of 120 people")).toBeTruthy();
  });
  it("is indeterminate with nothing to compute from, and shows a failure in words", () => {
    const { rerender } = render(<ImportProgress state="in_progress" />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBeNull();
    rerender(<ImportProgress state="failed" error="LinkedIn asked for a sign in" />);
    expect(screen.getByText("LinkedIn asked for a sign in")).toBeTruthy();
  });
});

describe("AccountPicker", () => {
  it("points to Accounts when none is connected", () => {
    render(<MemoryRouter><AccountPicker account={null} accounts={[]} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Connect one" }).getAttribute("href")).toBe("/accounts");
  });
  it("shows the locked state and disables the select", () => {
    render(<MemoryRouter><AccountPicker account={{ id: "1", name: "Ada" }} accounts={[{ id: "1", name: "Ada" }]} locked /></MemoryRouter>);
    expect(screen.getByText(/Locked/)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Search account" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("SourcePanel", () => {
  it("runs its action, and is disabled while busy", () => {
    const onAction = vi.fn();
    const { rerender } = render(<SourcePanel title="Existing connections" description="d" status="completed" actionLabel="Import connections" actionBusyLabel="Importing" ActionIcon={Download} busy={false} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Import connections" }));
    expect(onAction).toHaveBeenCalledOnce();
    rerender(<SourcePanel title="Existing connections" description="d" status="in_progress" actionLabel="Import connections" actionBusyLabel="Importing" ActionIcon={Download} busy onAction={onAction} />);
    expect((screen.getByRole("button", { name: "Importing" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Running")).toBeTruthy();
  });
  it("shows the last error and why the button is off", () => {
    render(<SourcePanel title="t" description="d" actionLabel="Sync" actionBusyLabel="Syncing" ActionIcon={Download} busy={false} disabled disabledReason="Pick an account first." error="Rate limited" onAction={() => {}} />);
    expect(screen.getByRole("alert").textContent).toContain("Rate limited");
    expect(screen.getByText("Pick an account first.")).toBeTruthy();
  });
});
