// @vitest-environment jsdom
/**
 * The REAL Lexical editor (the other campaign tests use a stand-in): text that holds a variable, for example text written by AI, must be drawn as a
 * pill and filled in by the preview. A raw {{first_name}} used to stay plain text and show up as written in the preview.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

// the Funding suite answer (suite access): on unless a test turns it off
const fundingSuite = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => ({ enabled: fundingSuite.enabled, loading: false }) }));
vi.mock("@/api/entities", () => ({ MessageTemplate: { filter: vi.fn().mockResolvedValue([]) }, Lead: { filter: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/api/appwriteClient", () => ({ storage: { getFilePreview: () => ({ href: "" }) } }));
vi.mock("@/lib/functions", () => ({ generateGroqResponse: vi.fn().mockResolvedValue({ generatedText: "AI TEXT" }) }));

import LexicalMessageEditor from "../LexicalMessageEditor";

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", RO);
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as any);
  Element.prototype.scrollIntoView = () => {};
  // Lexical scrolls the caret into view after an insert; jsdom has no layout
  (Range.prototype as any).getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} });
  (Range.prototype as any).getClientRects = () => [];
});
afterEach(() => cleanup());

const pills = (c: HTMLElement) => [...c.querySelectorAll(".lexical-smart-tag")] as HTMLElement[];
const mount = (initialMessage: string, extra: Record<string, unknown> = {}) =>
  render(<LexicalMessageEditor initialMessage={initialMessage} charLimit={2000} hideSaveButton hideTemplates compact={false} {...extra} />);

describe("the editor draws variables as pills", () => {
  it("the picker's own spelling {{first_name}} becomes a pill", async () => {
    const { container } = mount("Hi {{first_name}}, how is {{company}}?");
    await waitFor(() => expect(pills(container).length).toBe(2));
    expect(pills(container).map((p) => p.textContent)).toEqual(["First name", "Company"]);
  });
  it("the spellings AI writes become pills too: spaces, case, single braces, aliases", async () => {
    const { container } = mount("Hi {{ first_name }}, {companyName} / {{First Name}} / {{your_name}}");
    await waitFor(() => expect(pills(container).length).toBe(4));
    expect(pills(container).map((p) => p.textContent)).toEqual(["First name", "Company", "First name", "Your full name"]);
  });
  it("the older {{Lead First Name}} pill still works", async () => {
    const { container } = mount("Hi {{Lead First Name}}");
    await waitFor(() => expect(pills(container).length).toBe(1));
  });
  it("an unknown variable is a visible invalid pill with a warning, never a normal one", async () => {
    const { container } = mount("Hi {{nickname}}");
    await waitFor(() => expect(pills(container).length).toBe(1));
    const p = pills(container)[0]!;
    expect(p.classList.contains("lexical-smart-tag--invalid")).toBe(true);
    expect(p.title).toMatch(/not a known variable/i);
    expect(screen.getByRole("alert").textContent).toMatch(/\{\{nickname\}\}/);
  });
  it("a known variable shows no warning", async () => {
    mount("Hi {{first_name}}");
    await waitFor(() => expect(document.querySelectorAll(".lexical-smart-tag").length).toBe(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("pasting text with variables", () => {
  const paste = (el: HTMLElement, text: string) => {
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { getData: (t: string) => (t === "text/plain" ? text : ""), types: ["text/plain"], files: [], items: [] } });
    el.dispatchEvent(ev);
    return ev;
  };
  it("inserts pills for variables in AI written text", async () => {
    const { container } = mount("");
    const box = screen.getByRole("textbox", { name: "Message" });
    box.focus();
    await act(async () => {
      paste(box, "Hi {{ first_name }} at {company}");
    });
    await waitFor(() => expect(pills(container).map((p) => p.textContent)).toEqual(["First name", "Company"]));
  });
});

describe("the preview fills in the same variables", () => {
  const preview = () => screen.getByRole("region", { name: /live preview/i });
  it("{{first_name}}, {{ company }} and {firstName} show the lead's details, not the braces", async () => {
    vi.useFakeTimers();
    mount("Hi {{first_name}} at {{ company }} / {firstName}");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1700);
    });
    vi.useRealTimers();
    const text = preview().textContent ?? "";
    expect(text).toContain("Hi John at Innovate Inc. / John");
    expect(text).not.toMatch(/\{\{|\{first/);
  });
  it("an unknown variable stays visible in the preview exactly as it would be sent", async () => {
    vi.useFakeTimers();
    mount("Hi {{nickname}}");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1700);
    });
    vi.useRealTimers();
    expect(preview().textContent).toContain("Hi {{nickname}}");
  });
});
