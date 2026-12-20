// @vitest-environment jsdom
// Pluto's full page with a plan opened from the approval inbox (?plan=...): the plan sits inside the chat's own scroll area, so it is not
// squeezed into a capped box over an empty chat, and the empty chat welcome does not take the space under it.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => ({ copilot: {} as any }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/lib/api/ai-credits-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/ai-credits-api")>()), aiCreditsApi: { summary: vi.fn().mockResolvedValue({ enabled: false }) } }));
vi.mock("@/components/copilot/CopilotProvider", () => ({ useCopilot: () => h.copilot }));
vi.mock("@/components/copilot/ApprovalsTab", () => ({ ApprovalsTab: () => null }));
vi.mock("@/components/copilot/TodayTab", () => ({ TodayTab: () => null }));
vi.mock("@/components/copilot/InterviewWizard", () => ({ InterviewWizard: () => null }));
vi.mock("@/components/copilot/CopilotAvatar", () => ({ CopilotAvatar: () => null }));

import { CopilotView } from "@/components/copilot/CopilotView";

const chat = (items: any[] = []) => ({ items, busy: false, input: "", setInput: vi.fn(), send: vi.fn(), stop: vi.fn(), newChat: vi.fn(), blocked: null, conversations: [], conversationId: null, openConversation: vi.fn(), removeConversation: vi.fn(), proposals: {}, onApply: vi.fn(), onDismiss: vi.fn(), actions: {}, answers: {}, answerQuestion: vi.fn() });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof IntersectionObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  h.copilot = { name: "Pluto", chat: chat(), tab: "chat", setTab: vi.fn(), approvals: null, settings: { settings: { name: "Pluto", enabled: true }, usage: null }, getContext: () => ({ page: "other" }), briefingUnread: false, contextCarried: false, dropCarriedContext: vi.fn() };
});
afterEach(cleanup);
const mount = (top?: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><CopilotView variant="page" top={top} /></MemoryRouter></QueryClientProvider>);

describe("Pluto page with an opened plan", () => {
  it("shows the plan inside the chat's scroll area and no empty chat welcome under it", () => {
    mount(<div data-testid="opened-plan">Plan</div>);
    const plan = screen.getByTestId("opened-plan");
    expect(screen.getByTestId("copilot-messages")).toContainElement(plan);
    expect(screen.queryByText("What should Pluto do?")).toBeNull();
  });

  it("keeps the chat under the plan when there is one", () => {
    h.copilot.chat = chat([{ kind: "user", id: "u1", text: "Draft a reply to Anna" }]);
    mount(<div data-testid="opened-plan">Plan</div>);
    const plan = screen.getByTestId("opened-plan");
    const msg = screen.getByText("Draft a reply to Anna");
    expect(plan.compareDocumentPosition(msg) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("without a plan the empty chat still shows its welcome", () => {
    mount();
    expect(screen.getByText("What should Pluto do?")).toBeInTheDocument();
  });
});
