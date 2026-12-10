// @vitest-environment jsdom
/**
 * The client's shortlist page in the browser: no cookies are sent, an inactive link shows "This link is no longer active", a hidden name shows the label
 * and an "Ask for this candidate's name" button, and an answer posts only the item, the verdict and the comment. fetch is a recorder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("@/lib/auth-api", () => ({ API_URL: "https://api.test" }));
import PublicShortlistPage from "@/pages/PublicShortlist";

const TOKEN = "a".repeat(43);
const page = {
  title: "Backend Engineer: shortlist", intro: "Three people we think fit.", agency: "Northstar Talent", client: "Acme", job: { title: "Backend Engineer", location: "Berlin", workplace: "hybrid" }, hide_names: true,
  candidates: [
    { item_id: "i1", label: "Candidate 1", name: null, name_hidden: true, name_requested: false, headline: "Go engineer", current_role: "Engineer at Shop", location: "Berlin", years: 8, note: "Runs payments services.", fit: { summary: "Meets 2 of 2 must-haves", matches: ["Go", "Kubernetes"] }, feedback: null, feedback_comment: null },
  ],
};
let calls: Array<{ url: string; init: RequestInit }> = [];
function respond(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/shortlist/${TOKEN}`]}><Routes><Route path="/shortlist/:token" element={<PublicShortlistPage />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => { calls = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("public shortlist page", () => {
  it("an inactive link: one plain message, no cookies sent", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => { calls.push({ url, init }); return respond(404, { success: false, error: { code: "link_inactive", message: "This link is no longer active" } }); }));
    show();
    expect(await screen.findByRole("heading", { name: "This link is no longer active" })).toBeTruthy();
    expect(calls[0].url).toBe(`https://api.test/api/v1/public/recruit-shortlist/${TOKEN}`);
    expect(calls[0].init.credentials).toBe("omit");
  });

  it("hidden names, the shared fields, asking for a name and sending an answer", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (init.method === "POST") {
        const body = JSON.parse(String(init.body));
        return respond(200, { success: true, data: { ...page.candidates[0], name_requested: !!body.ask_name || page.candidates[0].name_requested, feedback: body.verdict ?? null, feedback_comment: body.comment ?? null } });
      }
      return respond(200, { success: true, data: page });
    }));
    show();
    expect(await screen.findByRole("heading", { name: /Candidate 1/ })).toBeTruthy();
    expect(screen.getByText("From Northstar Talent for Acme")).toBeTruthy();
    expect(screen.getByText("Runs payments services.")).toBeTruthy();
    expect(screen.getByText("8 years of experience")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Ask for this candidate's name" }));
    await waitFor(() => expect(screen.getByText(/You asked for this name/)).toBeTruthy());
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ item_id: "i1", ask_name: true });
    await userEvent.click(screen.getByRole("radio", { name: /Interested/ }));
    await userEvent.type(screen.getByRole("textbox", { name: /Comment on Candidate 1/ }), "Can they start in March?");
    await userEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Sent to the agency"));
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ item_id: "i1", verdict: "interested", comment: "Can they start in March?" });
    expect(calls.every((c) => c.init.credentials === "omit")).toBe(true);
  }, 30_000); // typing is slow on a busy machine
});
