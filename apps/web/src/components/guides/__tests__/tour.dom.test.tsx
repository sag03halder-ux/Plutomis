// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { TOURS } from "@/content/guides";
import { TourOverlay } from "../TourOverlay";

/** Interaction tests for the guided tours. They need jsdom and Testing Library (see the report). */

const tour = TOURS.find((t) => t.id === "inbox")!;
const noMotion = (reduced: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: reduced && q.includes("reduce"), media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false }));

beforeEach(() => {
  noMotion(false);
  Element.prototype.scrollIntoView = vi.fn();
  // jsdom has no layout: give targets a box so the spotlight has something to measure
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-tour") ? ({ top: 120, left: 200, width: 260, height: 40, right: 460, bottom: 160, x: 200, y: 120, toJSON: () => ({}) } as DOMRect) : ({ top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

function Page({ onTargetClick }: { onTargetClick: () => void }) {
  return (
    <div>
      <button data-tour="inbox-views" onClick={onTargetClick}>Views</button>
      <input aria-label="Search the inbox" />
      <ul data-tour="inbox-list"><li>One</li></ul>
    </div>
  );
}

function setup(index = 0, handlers: Partial<{ onNext: () => void; onBack: () => void; onClose: () => void }> = {}, onTargetClick = vi.fn()) {
  const h = { onNext: vi.fn(), onBack: vi.fn(), onClose: vi.fn(), ...handlers };
  const utils = render(<><Page onTargetClick={onTargetClick} /><TourOverlay tour={tour} index={index} {...h} /></>);
  return { ...utils, ...h, onTargetClick };
}

describe("TourOverlay", () => {
  it("is a labelled, non-modal dialog that says where you are", () => {
    setup(0);
    const card = screen.getByRole("dialog");
    expect(card.getAttribute("aria-modal")).toBe("false");
    expect(document.getElementById(card.getAttribute("aria-labelledby")!)!.textContent).toBe(tour.steps[0]!.title);
    expect(card.textContent).toContain("step 1 of 4");
    expect(card.textContent).toContain(tour.steps[0]!.body);
  });

  it("puts focus on the card so a keyboard user lands on it", async () => {
    setup(1);
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  });

  it("has Skip tour on every step", () => {
    for (let i = 0; i < tour.steps.length; i++) {
      const { unmount } = setup(i);
      expect(screen.getByRole("button", { name: "Skip tour" })).not.toBeNull();
      unmount();
    }
  });

  it("Escape closes it", async () => {
    const { onClose } = setup(0);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the arrow keys move between steps", async () => {
    const { onNext, onBack } = setup(1);
    await userEvent.keyboard("{ArrowRight}");
    expect(onNext).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{ArrowLeft}");
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("does not go back from the first step", async () => {
    const { onBack } = setup(0);
    await userEvent.keyboard("{ArrowLeft}");
    expect(onBack).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("never takes the arrow keys while the person is typing", async () => {
    const { onNext, onBack, onClose } = setup(1);
    const input = screen.getByLabelText("Search the inbox");
    input.focus();
    await userEvent.keyboard("abc{ArrowLeft}{ArrowRight}");
    expect(onNext).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe("abc");
    // Escape still closes, even from a field
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Next, Back and Done are real buttons that work with Enter and Space", async () => {
    const { onNext } = setup(1);
    const next = screen.getByRole("button", { name: "Next" });
    next.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onNext).toHaveBeenCalledTimes(2);
  });

  it("the last step says Done", () => {
    setup(tour.steps.length - 1);
    expect(screen.getByRole("button", { name: "Done" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("never blocks input: the layer ignores the pointer, only the card takes it, and the page still works", async () => {
    const { onTargetClick } = setup(0);
    const layer = screen.getByTestId("tour-overlay");
    expect(layer.className).toContain("pointer-events-none");
    expect((await screen.findByTestId("tour-spotlight")).parentElement).toBe(layer);
    expect(screen.getByRole("dialog").className).toContain("pointer-events-auto");
    await userEvent.click(screen.getByRole("button", { name: "Views" }));
    expect(onTargetClick).toHaveBeenCalledTimes(1);
    await userEvent.type(screen.getByLabelText("Search the inbox"), "hi");
    expect((screen.getByLabelText("Search the inbox") as HTMLInputElement).value).toBe("hi");
  });

  it("spotlights the target when it is on the page", async () => {
    setup(0);
    const spot = await screen.findByTestId("tour-spotlight");
    expect(spot.style.top).toBe("114px");
    expect(spot.style.width).toBe("272px");
  });

  it("falls back to a centred card when a step's target is not on the page", () => {
    // step 3 targets the composer, which this page does not have
    setup(2);
    expect(screen.queryByTestId("tour-spotlight")).toBeNull();
    expect(screen.getByRole("dialog").getAttribute("data-side")).toBe("center");
  });

  it("a step with no target at all is centred too", () => {
    setup(3);
    expect(screen.queryByTestId("tour-spotlight")).toBeNull();
    expect(screen.getByRole("dialog").getAttribute("data-side")).toBe("center");
  });

  it("respects reduced motion: no transitions and no smooth scrolling", async () => {
    noMotion(true);
    setup(0);
    expect((await screen.findByTestId("tour-spotlight")).className).not.toContain("transition");
    expect(screen.getByRole("dialog").className).not.toContain("transition");
    const calls = (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.calls;
    for (const c of calls) expect(c[0]).toMatchObject({ behavior: "auto" });
  });

  it("uses motion when it is not reduced", async () => {
    noMotion(false);
    setup(0);
    expect((await screen.findByTestId("tour-spotlight")).className).toContain("transition");
  });

  it("the close button closes", async () => {
    const { onClose } = setup(0);
    await userEvent.click(screen.getByRole("button", { name: "Close tour" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("TourProvider", () => {
  it("is not shown until it is started, goes to the tour's screen, finishing is remembered and skipping is not", async () => {
    const markTourDone = vi.fn();
    vi.doMock("@/hooks/useGuideProgress", () => ({ useWorkspaceGuideProgress: () => ({ progress: { tours: [], read: [], checks: {}, marked: [] }, markTourDone, markRead: vi.fn(), setMarked: vi.fn(), setChecked: vi.fn() }) }));
    vi.resetModules();
    const { TourProvider, useTourOptional } = await import("../TourProvider");
    function Starter() {
      const t = useTourOptional()!;
      const loc = useLocation();
      return <div><span data-testid="path">{loc.pathname}</span><button onClick={() => t.start("inbox")}>Show me</button></div>;
    }
    const ui = (
      <MemoryRouter initialEntries={["/guides/handle-replies"]}>
        <TourProvider>
          <Routes>
            <Route path="/guides/:slug" element={<Starter />} />
            <Route path="/inbox" element={<><Starter /><div data-tour="inbox-views">views</div></>} />
          </Routes>
        </TourProvider>
      </MemoryRouter>
    );
    render(ui);
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show me" }));
    expect(screen.getByTestId("path").textContent).toContain("/inbox");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("step 1 of 4");
    // walk to the end
    for (let i = 0; i < 3; i++) await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(markTourDone).toHaveBeenCalledWith("inbox");
    expect(screen.queryByRole("dialog")).toBeNull();

    // skip: not remembered as finished
    markTourDone.mockClear();
    await userEvent.click(screen.getAllByRole("button", { name: "Show me" })[0]!);
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    expect(markTourDone).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.doUnmock("@/hooks/useGuideProgress");
  });

  it("leaving the screen ends the tour", async () => {
    vi.doMock("@/hooks/useGuideProgress", () => ({ useWorkspaceGuideProgress: () => ({ progress: { tours: [], read: [], checks: {}, marked: [] }, markTourDone: vi.fn(), markRead: vi.fn(), setMarked: vi.fn(), setChecked: vi.fn() }) }));
    vi.resetModules();
    const { TourProvider, useTourOptional } = await import("../TourProvider");
    const { Link } = await import("react-router-dom");
    function Starter() {
      const t = useTourOptional()!;
      return <div><button onClick={() => t.start("lists")}>Start</button><Link to="/other">Elsewhere</Link></div>;
    }
    render(
      <MemoryRouter initialEntries={["/lists"]}>
        <TourProvider><Routes><Route path="/lists" element={<Starter />} /><Route path="/other" element={<div>other</div>} /></Routes></TourProvider>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByRole("dialog");
    await act(async () => { fireEvent.click(screen.getByRole("link", { name: "Elsewhere" })); });
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.doUnmock("@/hooks/useGuideProgress");
  });
});
