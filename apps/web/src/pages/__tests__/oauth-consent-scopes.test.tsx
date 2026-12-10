// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/auth-api", () => ({ API_URL: "https://api.test" }));
vi.mock("@/components/PageLoader", () => ({ PageLoader: () => <div>loading</div> }));

import OAuthConsentPage from "../OAuthConsent";

const FULL = ["openid", "profile", "email", "offline_access", "plutomis:read", "plutomis:write"];

function serve(data: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "content-type": "application/json" } })));
}
const mount = () => render(<MemoryRouter initialEntries={["/oauth/consent?consent_code=abc123"]}><OAuthConsentPage /></MemoryRouter>);
const noDashes = (el: HTMLElement) => expect(el.textContent ?? "").not.toMatch(/[–—]/);

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("OAuth consent page: the requested scopes in plain language", () => {
  it("lists what the API describes, including the changes the person confirms in the chat", async () => {
    serve({
      clientName: "Claude", redirectHost: "claude.ai", scopes: FULL, access: "write", canChange: true,
      permissions: [
        "See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM",
        "Act for you when you confirm in the chat: reply to messages and emails, publish posts, edit docs, update campaigns, tasks and the CRM",
        "Your name and email",
        "Stay connected until you disconnect it",
      ],
    });
    const { container } = mount();
    expect(await screen.findByText("See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM")).toBeInTheDocument();
    expect(screen.getByText(/Act for you when you confirm in the chat/)).toBeInTheDocument();
    expect(screen.getByText("Your name and email")).toBeInTheDocument();
    expect(screen.queryByText("openid")).toBeNull();
    expect(screen.getByText(/send replies, emails and posts for you/)).toBeInTheDocument();
    expect(screen.queryByText(/cannot make changes/)).toBeNull();
    noDashes(container);
  });

  it("says plainly that the assistant cannot make changes when only read access was asked for", async () => {
    serve({ clientName: "Claude", redirectHost: "claude.ai", scopes: ["openid", "plutomis:read", "offline_access"], access: "read", canChange: false, permissions: ["See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM", "Stay connected until you disconnect it"] });
    const { container } = mount();
    expect(await screen.findByText(/It cannot make changes\./)).toBeInTheDocument();
    expect(screen.queryByText(/Act for you when you confirm/)).toBeNull();
    noDashes(container);
  });

  it("still describes the scopes when an older API sends only the raw scope list", async () => {
    serve({ clientName: "Claude", redirectHost: "claude.ai", scopes: ["openid", "profile", "email", "plutomis:read"] });
    mount();
    expect(await screen.findByText("See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM")).toBeInTheDocument();
    expect(screen.getByText("Your name and email")).toBeInTheDocument();
    expect(screen.getByText(/It cannot make changes\./)).toBeInTheDocument();
  });

  it("says a connection with no Plutomis scope cannot use the data", async () => {
    serve({ clientName: "Old client", redirectHost: "x.example", scopes: ["openid"], access: "none", canChange: false, permissions: [] });
    mount();
    expect(await screen.findByText(/will not be able to read or change your Plutomis data/)).toBeInTheDocument();
  });
});
