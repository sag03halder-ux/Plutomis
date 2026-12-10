// @vitest-environment jsdom
/**
 * The suite selector (a dropdown like the workspace selector): the button shows the current suite, the menu lists the suites that are on with a check on
 * the current one, the keyboard works (arrows, Enter, Esc, type a letter), one suite draws nothing, the icon rail shows the tile with the same menu, and
 * the optional "More suites" section draws locked suites and never switches suite. Nothing reaches a server.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Sidebar, SidebarContent, SidebarProvider } from "@/components/ui/sidebar";
import { SuiteSwitcher, SUITE_META, type LockedSuite } from "@/components/funding/SuiteSwitcher";
import type { SuiteId } from "@/lib/funding-suite";
import { stubDom } from "./dom-stubs";

beforeAll(() => stubDom());
afterEach(() => cleanup());

const ALL: SuiteId[] = ["outreach", "funding", "recruit", "career"];

function draw(props: Partial<React.ComponentProps<typeof SuiteSwitcher>> = {}, provider: { defaultOpen?: boolean } = {}) {
  const onChange = vi.fn();
  const switcher = <SuiteSwitcher suite="outreach" onChange={onChange} suites={ALL} {...props} />;
  const view = render(
    <SidebarProvider {...provider}>
      {/* inside the real sidebar when a rail state is asked for, so the collapsed styles and the tooltip logic run */}
      {provider.defaultOpen === undefined ? switcher : <Sidebar collapsible="icon"><SidebarContent>{switcher}</SidebarContent></Sidebar>}
    </SidebarProvider>,
  );
  return { onChange, view };
}
const trigger = (name = "Suite: Outreach. Change suite") => screen.getByRole("button", { name });

describe("suite selector: the button", () => {
  it("shows the suite name, its one-line description and a menu popup, like the workspace selector", () => {
    draw({ suite: "funding" });
    const b = trigger("Suite: Funding. Change suite");
    expect(b.textContent).toContain("Funding");
    expect(b.textContent).toContain("Raise from investors");
    expect(b.getAttribute("aria-haspopup")).toBe("menu");
    expect(b.getAttribute("aria-expanded")).toBe("false");
    expect(b.getAttribute("data-size")).toBe("lg");
  });
  it("has a name, a description and an icon for each of the four suites", () => {
    expect(Object.keys(SUITE_META).sort()).toEqual([...ALL].sort());
    for (const id of ALL) {
      expect(SUITE_META[id].label.length).toBeGreaterThan(0);
      expect(SUITE_META[id].description).not.toMatch(/—/);
    }
    expect(SUITE_META.recruit.description).toBe("Hire with LinkedIn");
    expect(SUITE_META.career.description).toBe("Find your next job");
  });
  it("draws nothing with one suite (or none) on", () => {
    const { view } = draw({ suites: ["outreach"] });
    expect(view.container.querySelector("[data-testid=suite-selector]")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("falls back to the first listed suite when the current one is not on", () => {
    draw({ suite: "career", suites: ["outreach", "funding"] });
    expect(trigger("Suite: Outreach. Change suite")).toBeTruthy();
  });
});

describe("suite selector: the menu", () => {
  it("opens on a click and lists only the suites that are on, in the fixed order, with a check on the current one", async () => {
    draw({ suite: "recruit", suites: ["career", "recruit", "outreach"] });
    await userEvent.click(trigger("Suite: Recruit. Change suite"));
    expect(screen.getByRole("menu")).toBeTruthy();
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["OutreachLinkedIn and email", "RecruitHire with LinkedIn", "CareerFind your next job"]);
    expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(items[1]!.querySelector("svg.lucide-check")).toBeTruthy();
    expect(items[0]!.querySelector("svg.lucide-check")).toBeNull();
    expect(screen.queryByText("More suites")).toBeNull();
  });
  it("lists four suites with their descriptions", async () => {
    draw();
    await userEvent.click(trigger());
    const items = await screen.findAllByRole("menuitemradio");
    expect(items).toHaveLength(4);
    expect(items[1]!.textContent).toContain("Raise from investors");
  });
  it("picking another suite reports it once and closes the menu", async () => {
    const { onChange } = draw();
    await userEvent.click(trigger());
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Career/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("career");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
  it("picking the current suite changes nothing but closes the menu", async () => {
    const { onChange } = draw({ suite: "funding" });
    await userEvent.click(trigger("Suite: Funding. Change suite"));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Funding/ }));
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});

describe("suite selector: keyboard", () => {
  it("Enter on the button opens the menu, the arrows move, Enter picks", async () => {
    const { onChange } = draw();
    const user = userEvent.setup();
    trigger().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(expect.stringMatching(/^(funding|recruit)$/));
    expect(onChange.mock.calls[0]![0]).not.toBe("outreach");
  });
  it("ArrowDown on the button opens it with the first suite focused; ArrowDown then ArrowUp returns", async () => {
    draw();
    const user = userEvent.setup();
    trigger().focus();
    await user.keyboard("{ArrowDown}");
    const items = await screen.findAllByRole("menuitemradio");
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[1]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(items[0]);
  });
  it("Escape closes the menu without picking and gives the focus back to the button", async () => {
    const { onChange } = draw();
    const user = userEvent.setup();
    trigger().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger());
  });
  it("typing a letter jumps to the suite that starts with it", async () => {
    const { onChange } = draw();
    const user = userEvent.setup();
    trigger().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("c");
    await waitFor(() => expect((document.activeElement as HTMLElement).textContent).toContain("Career"));
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("career");
  });
});

describe("suite selector: the icon rail", () => {
  it("shows only the suite tile (the text hides) and opens the same menu", async () => {
    draw({ suite: "funding" }, { defaultOpen: false });
    const b = trigger("Suite: Funding. Change suite");
    // the rail hides the name and line with CSS (group-data-[collapsible=icon]) on the button: the button keeps its accessible name and its tile
    expect(b.querySelector("svg.lucide-banknote")).toBeTruthy();
    expect(b.closest("[data-state=collapsed]")).toBeTruthy();
    await userEvent.click(b);
    expect((await screen.findAllByRole("menuitemradio")).length).toBe(4);
  });
  it("names the suite in the tooltip text so the icon alone is not the only cue", async () => {
    draw({ suite: "career" }, { defaultOpen: false });
    const user = userEvent.setup();
    await user.hover(trigger("Suite: Career. Change suite"));
    expect((await screen.findAllByText("Suite: Career")).length).toBeGreaterThan(0);
  });
});

describe("suite selector: More suites (locked)", () => {
  const locked = (pick = vi.fn()): LockedSuite[] => [
    { id: "recruit", label: "Recruit", action: "Try it", onSelect: pick },
    { id: "career", label: "Career", action: "Upgrade", onSelect: () => {} },
  ];
  it("draws nothing for an empty or missing list", async () => {
    draw({ lockedSuites: [] });
    await userEvent.click(trigger());
    await screen.findByRole("menu");
    expect(screen.queryByText("More suites")).toBeNull();
    expect(document.querySelector("[data-testid^=locked-suite-]")).toBeNull();
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
  });
  it("lists locked suites under a separator with their action word, and pressing one runs its action without switching suite", async () => {
    const pick = vi.fn();
    const { onChange } = draw({ suites: ["outreach", "funding"], lockedSuites: locked(pick) });
    await userEvent.click(trigger());
    await screen.findByRole("menu");
    expect(screen.getByText("More suites")).toBeTruthy();
    expect(screen.getAllByRole("separator")).toHaveLength(1);
    const recruit = screen.getByRole("menuitem", { name: "Recruit, locked. Try it" });
    expect(recruit.textContent).toContain("Try it");
    expect(screen.getByRole("menuitem", { name: "Career, locked. Upgrade" }).textContent).toContain("Upgrade");
    // only the suites that are on are choices
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    await userEvent.click(recruit);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
  it("the locked entries are reachable by keyboard", async () => {
    const pick = vi.fn();
    draw({ suites: ["outreach", "funding"], lockedSuites: locked(pick) });
    const user = userEvent.setup();
    trigger().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{End}");
    await waitFor(() => expect((document.activeElement as HTMLElement).getAttribute("data-testid")).toBe("locked-suite-career"));
    await user.keyboard("{ArrowUp}{Enter}");
    expect(pick).toHaveBeenCalledTimes(1);
  });
});
