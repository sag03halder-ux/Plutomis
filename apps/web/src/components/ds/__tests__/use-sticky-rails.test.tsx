// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useStickyRails } from "../useStickyRails";
import { TargetingLayout } from "@/components/campaigns/targeting/TargetingLayout";
import { GuideToc } from "@/components/guides/GuideToc";
import { guideBySlug } from "@/content/guides";
import type { Guide } from "@/content/guides/types";

function Rail({ enabled }: { enabled?: boolean }) {
  useStickyRails(enabled);
  return <aside>rail</aside>;
}

let main: HTMLElement;
beforeEach(() => {
  main = document.createElement("main");
  main.id = "main";
  document.body.appendChild(main);
});
afterEach(() => {
  cleanup();
  main.remove();
});

describe("useStickyRails", () => {
  it("marks <main> while the rail is on screen and clears the mark when it goes", () => {
    const { unmount } = render(<Rail />, { container: main.appendChild(document.createElement("div")) });
    expect(main).toHaveAttribute("data-sticky-rails", "1");
    unmount();
    expect(main).not.toHaveAttribute("data-sticky-rails");
  });

  it("counts several rails on one page and keeps the mark until the last one is gone", () => {
    const a = render(<Rail />, { container: main.appendChild(document.createElement("div")) });
    const b = render(<Rail />, { container: main.appendChild(document.createElement("div")) });
    expect(main).toHaveAttribute("data-sticky-rails", "2");
    a.unmount();
    expect(main).toHaveAttribute("data-sticky-rails", "1");
    b.unmount();
    expect(main).not.toHaveAttribute("data-sticky-rails");
  });

  it("does nothing when it is switched off, and follows the switch", () => {
    const { rerender } = render(<Rail enabled={false} />, { container: main.appendChild(document.createElement("div")) });
    expect(main).not.toHaveAttribute("data-sticky-rails");
    rerender(<Rail enabled />);
    expect(main).toHaveAttribute("data-sticky-rails", "1");
    rerender(<Rail enabled={false} />);
    expect(main).not.toHaveAttribute("data-sticky-rails");
  });

  it("does nothing outside the app shell (a public page has no #main)", () => {
    main.remove();
    expect(() => render(<Rail />)).not.toThrow();
    document.body.appendChild(main);
  });
});

describe("the shell and the rails agree", () => {
  it("the shell turns the mark into overflow: clip from lg up, and only on the normal page (not the Pluto focus page)", () => {
    const app = readFileSync(resolve(__dirname, "../../../App.tsx"), "utf8");
    const mainTag = app.split("\n").find((l) => l.includes('<main id="main"')) ?? "";
    expect(mainTag).toContain("lg:data-[sticky-rails]:overflow-clip");
    // the focus layout (first branch) keeps its own scrolling
    const [focusBranch] = mainTag.split(" : ");
    expect(focusBranch).not.toContain("data-[sticky-rails]");
  });
});

describe("TargetingLayout rail", () => {
  it("is sticky with a height of its own and asks for the shell's clip", () => {
    const { container } = render(<TargetingLayout setup={<p>setup</p>} rail={<p>rail</p>} results={<p>results</p>} />, { container: main.appendChild(document.createElement("div")) });
    const aside = container.querySelector("aside[aria-label=Audience]") as HTMLElement;
    expect(aside).toHaveClass("lg:sticky", "lg:top-4", "lg:max-h-[calc(100svh-2rem)]", "lg:overflow-y-auto");
    expect(main).toHaveAttribute("data-sticky-rails", "1");
  });

  it("does not touch the shell when there is no rail", () => {
    render(<TargetingLayout setup={<p>setup</p>} results={<p>results</p>} />, { container: main.appendChild(document.createElement("div")) });
    expect(main).not.toHaveAttribute("data-sticky-rails");
  });
});

describe("GuideToc", () => {
  it("is a sticky list with its own scrollbar on a long guide, and asks for the shell's clip", () => {
    const { container } = render(<GuideToc guide={guideBySlug("launch-first-campaign")!} />, { container: main.appendChild(document.createElement("div")) });
    const nav = container.querySelector("nav.sticky") as HTMLElement;
    expect(nav).toHaveClass("lg:block", "max-h-[calc(100svh-6rem)]", "overflow-y-auto");
    expect(main).toHaveAttribute("data-sticky-rails", "1");
  });

  it("renders nothing, and leaves the shell alone, for a guide with fewer than two headings", () => {
    const { container } = render(<GuideToc guide={{ ...guideBySlug("welcome")!, blocks: [] } as Guide} />, { container: main.appendChild(document.createElement("div")) });
    expect(container).toBeEmptyDOMElement();
    expect(main).not.toHaveAttribute("data-sticky-rails");
  });
});
