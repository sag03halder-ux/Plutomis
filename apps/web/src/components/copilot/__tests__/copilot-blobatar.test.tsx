import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const hook = vi.hoisted(() => ({ ref: vi.fn(), useGaze: vi.fn() }));
const seen = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));

vi.mock("@blobatar/react/gaze", () => ({ useGaze: (...a: unknown[]) => { hook.useGaze(...a); return { ref: hook.ref, lookAt: vi.fn(), remeasure: vi.fn() }; } }));
vi.mock("@blobatar/react", () => ({ Blobatar: (p: Record<string, unknown>) => { seen.props.push(p); return <svg data-testid="blobatar" />; } }));
vi.mock("blobatar/expression", () => ({ thinking: { id: "thinking" } }));
vi.mock("blobatar/motion.css", () => ({}));
vi.mock("blobatar/gaze.css", () => ({}));

import CopilotBlobatar, { attachGaze } from "../CopilotBlobatar";

beforeEach(() => { hook.useGaze.mockClear(); hook.ref.mockClear(); seen.props.length = 0; });

describe("CopilotBlobatar gaze wiring", () => {
  it("starts the gaze hook following the pointer, with an excursion set, and draws the animated face", () => {
    renderToStaticMarkup(<CopilotBlobatar seed="ws1:Xupy" size={48} still={false} />);
    expect(hook.useGaze).toHaveBeenCalledWith({ travel: 7, lookAt: "pointer" });
    const p = seen.props[0]!;
    expect(p.name).toBe("alain00");
    expect(p.animate).toBe("hover");
    expect(p.size).toBe(48);
    expect(p.expression).toBeUndefined();
  });
  it("wears blobatar's thinking face only while Xupy works", () => {
    renderToStaticMarkup(<CopilotBlobatar seed="s" size={28} still={false} thinking />);
    expect(seen.props[0]!.expression).toEqual({ id: "thinking" });
  });
  it("is still and never starts the gaze driver under reduced motion", () => {
    renderToStaticMarkup(<CopilotBlobatar seed="s" size={48} still />);
    expect(hook.useGaze).not.toHaveBeenCalled();
    expect(seen.props[0]!.animate).toBeUndefined();
  });
});

describe("Xupy's look: the blobatar settings picked in the tuner", () => {
  const look = (still: boolean, thinking = false) => {
    seen.props.length = 0;
    renderToStaticMarkup(<CopilotBlobatar seed="ws1:Xupy" size={56} still={still} thinking={thinking} />);
    return seen.props[0]!;
  };
  it("is always the creature alain00, round, hue 225, with no backdrop, whatever the workspace and whether it moves or not", () => {
    for (const still of [false, true]) {
      const p = look(still);
      expect(p.name).toBe("alain00");
      expect(p.traits).toEqual({ shape: 0.11 }); // "round": never the droplet, triangle or hexagon the library can also draw
      expect(p.hue).toBe(225);
      expect(p.background).toBeUndefined();
      expect(p.palette).toBeUndefined();
    }
  });
  it("animates on hover, and all the time while Xupy is working", () => {
    expect(look(false).animate).toBe("hover");
    expect(look(false, true).animate).toBe("always");
  });
});

describe("attachGaze (React 18 has no ref prop on the adapter, so the SVG is found inside our wrapper)", () => {
  const svg = {} as Element;
  const host = (node: Element | null) => ({ querySelector: (sel: string) => (sel === "svg" ? node : null) }) as unknown as ParentNode;
  it("gives the hook the SVG once, and only again when the element changed", () => {
    const last = { node: null as Element | null };
    attachGaze(host(svg), hook.ref, last);
    attachGaze(host(svg), hook.ref, last); // same element on the next render: the driver is not restarted
    expect(hook.ref).toHaveBeenCalledTimes(1);
    expect(hook.ref).toHaveBeenCalledWith(svg);
    attachGaze(host({} as Element), hook.ref, last);
    expect(hook.ref).toHaveBeenCalledTimes(2);
  });
  it("hands null when the face is gone", () => {
    const last = { node: svg };
    attachGaze(host(null), hook.ref, last);
    expect(hook.ref).toHaveBeenCalledWith(null);
  });
});
