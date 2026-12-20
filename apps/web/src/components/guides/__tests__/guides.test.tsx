import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { GuideLink } from "../GuideLink";
import { PathCard } from "../PathCard";
import { GuideBody } from "../GuideBlocks";
import { GuideToc, tocOf } from "../GuideToc";
import { HelpfulVote } from "../HelpfulVote";
import { WELCOME_CHOICES, WelcomeView, isFirstRun } from "../WelcomeDialog";
import { GUIDES, guideBySlug } from "@/content/guides";
import { EMPTY_SIGNALS, derivePath, summarizePath } from "@/lib/guides/path";

const html = (node: ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

describe("GuideLink", () => {
  it("links to the guide and names it", () => {
    const out = html(<GuideLink slug="connect-linkedin" />);
    expect(out).toContain('href="/guides/connect-linkedin"');
    expect(out).toContain('aria-label="Guide: Connect LinkedIn safely"');
    expect(out).toContain("Guide");
  });
  it("has an icon variant for crowded headers, still with an accessible name", () => {
    const out = html(<GuideLink slug="handle-replies" variant="icon" />);
    expect(out).toContain('href="/guides/handle-replies"');
    expect(out).toContain('aria-label="Guide: Handle replies in the Inbox"');
  });
  it("renders nothing for an unknown slug, never a dead link", () => {
    expect(html(<GuideLink slug="nope" />)).toBe("");
  });
  it("every slug the pages use resolves", () => {
    for (const slug of ["connect-linkedin", "launch-first-campaign", "build-first-list", "handle-replies", "meet-copilot", "meetings-and-booking", "teach-it-about-your-company"]) {
      expect(html(<GuideLink slug={slug} />), slug).toContain(`/guides/${slug}`);
    }
  });
});

describe("PathCard", () => {
  const steps = derivePath({
    linkedin: { total: 1, active: 1 },
    email: { total: 0, active: 0 },
    lists: { lists: 0, people: 0 },
    messages: { count: 0 },
    campaigns: { total: 0, withSequence: 0, started: 0 },
  });
  const card = (s = steps, loading = false) => html(<PathCard steps={s} summary={summarizePath(s)} loading={loading} onMark={() => undefined} />);

  it("shows each step with a status word, never colour alone", () => {
    const out = card();
    expect(out).toContain("Connect LinkedIn");
    expect(out).toMatch(/>Done</);
    expect(out).toMatch(/>Next</);
    expect(out).toMatch(/>Not yet</);
    expect(out).toContain("1 of 6 done");
    expect(out).toContain('aria-current="step"');
  });
  it("shows no status for a step with no signal, and offers to tick it", () => {
    const reply = steps.find((s) => s.id === "reply")!;
    expect(reply.status).toBe("none");
    const out = card();
    expect(out).toContain("I have done this");
    // the reply step is the last item: it carries no status chip
    const li = out.split("<li").pop()!;
    expect(li).not.toMatch(/>(Done|Next|Not yet|Needs you)</);
  });
  it("with no signal anywhere, it hides the progress line instead of showing 0 of 6", () => {
    const out = card(derivePath(EMPTY_SIGNALS));
    expect(out).not.toContain("of 6 done");
    expect(out).not.toMatch(/>Not yet</);
  });
  it("says so when an account needs a new sign in", () => {
    const out = card(derivePath({ ...EMPTY_SIGNALS, linkedin: { total: 1, active: 0 } }));
    expect(out).toContain("Needs you");
    expect(out).toContain("sign in again");
  });
  it("is a busy, labelled skeleton while it checks", () => {
    const out = card(steps, true);
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain("Connect LinkedIn");
  });
  it("optional steps say so", () => {
    expect(card()).toContain("Optional");
  });
});

describe("GuideBody", () => {
  it("renders every guide without throwing and keeps the tone words for screen readers", () => {
    for (const g of GUIDES) {
      const out = html(<GuideBody guide={g} checked={[]} onCheck={() => undefined} />);
      expect(out.length, g.slug).toBeGreaterThan(500);
    }
    const out = html(<GuideBody guide={guideBySlug("keep-account-safe")!} checked={[]} onCheck={() => undefined} />);
    expect(out).toContain("Be careful: ");
    expect(out).toContain("Why this matters: ");
  });
  it("draws the diagram with its caption as the accessible name, and hides the drawing itself", () => {
    const out = html(<GuideBody guide={guideBySlug("welcome")!} checked={[]} onCheck={() => undefined} />);
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="Four things happen, in this order. Pluto can help with each of them."');
    expect(out).toContain('aria-hidden="true"');
  });
  it("shows ticked checklist items and the count", () => {
    const g = guideBySlug("welcome")!;
    const idx = g.blocks.findIndex((b) => b.type === "checklist");
    const out = html(<GuideBody guide={g} checked={[`${idx}:0`]} onCheck={() => undefined} />);
    expect(out).toContain("1 of 3");
    expect(out).toContain("line-through");
  });
  it("turns inline links into router links", () => {
    const out = html(<GuideBody guide={guideBySlug("welcome")!} checked={[]} onCheck={() => undefined} />);
    expect(out).toContain('href="/accounts"');
    expect(out).toContain('href="/guides/meet-copilot"');
    expect(out).not.toContain("](/");
  });
});

describe("GuideToc", () => {
  it("lists the headings of a long guide, with anchors", () => {
    const g = guideBySlug("launch-first-campaign")!;
    const out = html(<GuideToc guide={g} />);
    for (const h of tocOf(g)) expect(out).toContain(`href="#${h.id}"`);
    expect(out).toContain("On this page");
  });
});

describe("HelpfulVote", () => {
  it("says nothing is sent, and shows the pressed state", () => {
    expect(html(<HelpfulVote vote={null} onVote={() => undefined} />)).toContain("Nothing is sent");
    expect(html(<HelpfulVote vote="yes" onVote={() => undefined} />)).toContain('aria-pressed="true"');
  });
});

describe("WelcomeView and first run", () => {
  it("offers the three paths, each to the right screen", () => {
    expect(WELCOME_CHOICES.map((c) => [c.title, c.to])).toEqual([
      ["Connect LinkedIn", "/accounts?guide=accounts"],
      ["Import people", "/lists?guide=lists"],
      ["Meet Pluto", "/copilot?guide=copilot"],
    ]);
  });
  it("only counts as first run when both LinkedIn and campaigns were read and are empty", () => {
    expect(isFirstRun({ ...EMPTY_SIGNALS, linkedin: { total: 0, active: 0 }, campaigns: { total: 0, withSequence: 0, started: 0 } })).toBe(true);
    expect(isFirstRun({ ...EMPTY_SIGNALS, linkedin: { total: 0, active: 0 } })).toBe(false);
    expect(isFirstRun({ ...EMPTY_SIGNALS, campaigns: { total: 0, withSequence: 0, started: 0 } })).toBe(false);
    expect(isFirstRun(EMPTY_SIGNALS)).toBe(false);
    expect(isFirstRun({ ...EMPTY_SIGNALS, linkedin: { total: 1, active: 1 }, campaigns: { total: 0, withSequence: 0, started: 0 } })).toBe(false);
    expect(isFirstRun({ ...EMPTY_SIGNALS, linkedin: { total: 0, active: 0 }, campaigns: { total: 2, withSequence: 0, started: 0 } })).toBe(false);
  });
  it("is closed when not open", () => {
    expect(html(<WelcomeView open={false} onDismiss={() => undefined} />)).toBe("");
  });
});
