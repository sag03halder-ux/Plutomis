import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { Field, OverrideControl, PROFILE_CONSUMERS, ProvenanceBadge, Section, UsesProfileCard, WhereUsed, consumerById, mergeChips, provenanceLabel } from "..";

const html = (node: ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

describe("Section", () => {
  it("renders a titled card with a hint, a badge and actions", () => {
    const out = html(<Section id="s" title="Keywords" hint="The one list." badge={<span>BADGE</span>} actions={<button>ACT</button>}>BODY</Section>);
    expect(out).toContain("<h2");
    expect(out).toContain("Keywords");
    expect(out).toContain("The one list.");
    expect(out).toContain("BADGE");
    expect(out).toContain("ACT");
    expect(out).toContain("BODY");
    expect(out).toContain('aria-labelledby="s-title"');
    expect(out).toContain("rounded-xl border bg-card");
  });
  it("works without a hint or id", () => {
    const out = html(<Section title="Only title">x</Section>);
    expect(out).not.toContain("aria-labelledby");
    expect(out).not.toContain("<p class=\"text-xs");
  });
});

describe("Field", () => {
  it("ties the label to the control, and shows the hint", () => {
    const out = html(<Field id="a" label="Job titles" hint="Comma separated"><input id="a" /></Field>);
    expect(out).toContain('for="a"');
    expect(out).toContain("Job titles");
    expect(out).toContain("Comma separated");
  });
  it("an error replaces the hint and is announced", () => {
    const out = html(<Field id="a" label="X" hint="HINT" error="Too long"><input id="a" /></Field>);
    expect(out).toContain('role="alert"');
    expect(out).toContain("Too long");
    expect(out).not.toContain("HINT");
  });
  it("puts a badge beside the label", () => {
    expect(html(<Field label="X" badge={<ProvenanceBadge kind="ai" />}><input /></Field>)).toContain("AI-created");
  });
});

describe("ProvenanceBadge", () => {
  it("says it in words: AI-created, different here, inherited from the profile or from a named source", () => {
    expect(provenanceLabel("ai")).toBe("AI-created");
    expect(provenanceLabel("overridden")).toBe("Different here");
    expect(provenanceLabel("inherited")).toBe("Inherited from your Business Profile");
    expect(provenanceLabel("inherited", "the workspace default")).toBe("Inherited from the workspace default");
    const out = html(<ProvenanceBadge kind="inherited" />);
    expect(out).toContain('data-provenance="inherited"');
    expect(out).toContain("Inherited from your Business Profile");
  });
});

describe("WhereUsed", () => {
  it("lists every entry of the registry with its fields and link, and custom bodies", () => {
    const entries = PROFILE_CONSUMERS.map((c) => ({ id: c.id, name: c.name, reads: c.reads, href: c.href, hrefLabel: "Open" }));
    const out = html(<WhereUsed entries={[...entries, { id: "x", name: "Custom", children: <b>LIVE STATE</b> }]} />);
    for (const c of PROFILE_CONSUMERS) {
      expect(out).toContain(c.name);
      expect(out).toContain(`data-consumer="${c.id}"`);
      for (const r of c.reads) expect(out).toContain(r.label.replace(/&/g, "&amp;").replace(/'/g, "&#x27;"));
    }
    expect(out).toContain("LIVE STATE");
    expect(out).toContain("Where this is used");
  });
  it("shows the empty text only when there is nothing else to say", () => {
    expect(html(<WhereUsed entries={[{ id: "a", name: "A", empty: "Nothing yet" }]} />)).toContain("Nothing yet");
    expect(html(<WhereUsed entries={[{ id: "a", name: "A", lines: ["Has a line"], empty: "Nothing yet" }]} />)).not.toContain("Nothing yet");
  });
});

describe("OverrideControl", () => {
  const base = { label: "Voice", inherited: <span>INHERITED VALUE</span>, editor: <span>EDITOR</span>, onOverride: () => {}, onReset: () => {} };
  it("not overridden: the inherited value, the badge, an edit link and the override button", () => {
    const out = html(<OverrideControl {...base} overridden={false} />);
    expect(out).toContain("INHERITED VALUE");
    expect(out).not.toContain("EDITOR");
    expect(out).toContain("Inherited from your Business Profile");
    expect(out).toContain('href="/settings?tab=business-profile"');
    expect(out).toContain("Make it different here");
  });
  it("overridden: the editor, the different-here badge and a way back", () => {
    const out = html(<OverrideControl {...base} overridden />);
    expect(out).toContain("EDITOR");
    expect(out).not.toContain("INHERITED VALUE");
    expect(out).toContain("Different here");
    expect(out).toContain("Use the profile&#x27;s value");
  });
  it("a reader cannot override or reset", () => {
    expect(html(<OverrideControl {...base} overridden={false} canEdit={false} />)).not.toContain("Make it different here");
    expect(html(<OverrideControl {...base} overridden canEdit={false} />)).not.toContain("Use the profile");
  });
});

describe("UsesProfileCard and the consumer registry", () => {
  it("a compact card with the edit link and the line of that consumer", () => {
    const out = html(<UsesProfileCard consumer="reply_bot" />);
    expect(out).toContain("Uses your Business profile");
    expect(out).toContain("(edit)");
    expect(out).toContain('href="/settings?tab=business-profile"');
    expect(out).toContain('data-uses-profile="reply_bot"');
    expect(out).toContain(consumerById("reply_bot").usesLine.replace(/'/g, "&#x27;"));
  });
  it("the registry lists the five consumers once each, in order, and says which are not connected", () => {
    expect(PROFILE_CONSUMERS.map((c) => c.id)).toEqual(["content_automation", "reply_bot", "booking_bot", "lead_finding", "copilot"]);
    expect(PROFILE_CONSUMERS.filter((c) => c.status === "planned").map((c) => c.id)).toEqual(["lead_finding"]);
    for (const c of PROFILE_CONSUMERS) {
      expect(c.reads.length).toBeGreaterThan(0);
      expect(c.href.startsWith("/")).toBe(true);
    }
  });
});

describe("mergeChips (moved with ChipInput into the kit)", () => {
  it("trims, drops empties, de-duplicates case-insensitively and respects the cap", () => {
    expect(mergeChips(["AI SDR"], ["  ai  sdr ", "Outbound", "", "outbound"], 10)).toEqual(["AI SDR", "Outbound"]);
    expect(mergeChips([], ["a", "b", "c"], 2)).toEqual(["a", "b"]);
  });
});
