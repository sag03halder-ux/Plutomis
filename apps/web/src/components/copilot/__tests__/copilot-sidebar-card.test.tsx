import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CopilotCardView, cardBadge, COPILOT_CARD_SUBTITLE } from "../CopilotSidebarCard";
import { CopilotAvatar } from "../CopilotAvatar";

const render = (props: Partial<React.ComponentProps<typeof CopilotCardView>> = {}) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <CopilotCardView name="Xupy" workspaceId="ws1" collapsed={false} badge={null} active={false} hint="Ctrl J" onOpen={() => undefined} {...props} />
    </TooltipProvider>,
  );

afterEach(() => vi.unstubAllGlobals());

describe("CopilotSidebarCard", () => {
  it("shows the configured name, the one line, the shortcut and an accessible name", () => {
    const out = render({ name: "Sidekick" });
    expect(out).toContain("Sidekick");
    expect(out).toContain(COPILOT_CARD_SUBTITLE);
    expect(out).toContain("Ctrl J");
    expect(out).toContain('aria-label="Open Sidekick"');
    expect(out).toMatch(/<button[^>]*type="button"/); // a real button: Enter and Space open it
    expect(out).toContain("h-[4.75rem]"); // about twice a nav row
    expect(out).toContain('data-collapsed="false"');
  });
  it("shows a count when approvals wait, and says so in the name", () => {
    const out = render({ badge: "3" });
    expect(out).toContain('data-testid="copilot-card-badge"');
    expect(out).toContain('aria-label="Open Xupy, 3 waiting for you"');
    expect(render()).not.toContain("copilot-card-badge");
    expect(cardBadge(0)).toBeNull();
    expect(cardBadge(7)).toBe("7");
    expect(cardBadge(250)).toBe("99+");
    expect(cardBadge(5, true)).toBeNull(); // a read-only member has nothing to approve
  });
  it("in the icon rail it is just the face, still labelled", () => {
    const out = render({ collapsed: true, badge: "2" });
    expect(out).toContain('data-collapsed="true"');
    expect(out).not.toContain(COPILOT_CARD_SUBTITLE);
    expect(out).toContain("size-10");
    expect(out).toContain('aria-label="Open Xupy, 2 waiting for you"');
    expect(out).toContain("copilot-avatar");
  });
  it("marks the card active while the panel is open", () => {
    expect(render({ active: true })).toContain('aria-expanded="true"');
    expect(render({ active: false })).toContain('aria-expanded="false"');
  });
  it("holds a plain circle until the blobatar chunk has loaded", () => {
    expect(render()).toContain("copilot-avatar-placeholder");
  });
});

describe("CopilotAvatar and reduced motion", () => {
  const avatar = () => renderToStaticMarkup(<CopilotAvatar workspaceId="ws1" name="Xupy" size={48} />);
  it("is live by default and seeded from the workspace and name", () => {
    const out = avatar();
    expect(out).toContain('data-motion="live"');
    expect(out).toContain('data-seed="ws1:Xupy"');
  });
  it("sits in a square box (so the face is never squashed), clipped round", () => {
    const out = avatar();
    expect(out).toContain("rounded-full");
    expect(out).toContain("aspect-square");
    expect(out).toContain("overflow-hidden");
    expect(out).toContain("width:48px;height:48px");
  });
  it("is still when the system asks for less motion", () => {
    vi.stubGlobal("window", { matchMedia: (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }) });
    expect(avatar()).toContain('data-motion="reduced"');
  });
  it("older answers use a still face (only the newest one follows the pointer)", () => {
    expect(renderToStaticMarkup(<CopilotAvatar workspaceId="ws1" name="Xupy" live={false} />)).toContain('data-motion="still"');
  });
});
