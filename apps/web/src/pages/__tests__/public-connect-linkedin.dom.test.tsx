// @vitest-environment jsdom
/**
 * The public LinkedIn connect page (/connect-linkedin/<token>): every state the person can see. fetch is a recorder; no cookies may be sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("@/lib/auth-api", () => ({ API_URL: "https://api.test" }));
import PublicConnectLinkedInPage from "@/pages/PublicConnectLinkedIn";

const TOKEN = "tok_" + "a".repeat(40);
const BASE = { success: true, status: "pending", workspace_name: "Acme Sales", invited_by: "Sam", label: "Priya", expires_at: "2030-01-04T10:00:00.000Z", account_name: null };
let calls: Array<{ url: string; init: RequestInit }> = [];

function respond(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
}
function show(search = "", props: { pollMs?: number; pollTimeoutMs?: number } = {}) {
  return render(
    <MemoryRouter initialEntries={[`/connect-linkedin/${TOKEN}${search}`]}>
      <Routes>
        <Route path="/connect-linkedin/:token" element={<PublicConnectLinkedInPage {...props} />} />
      </Routes>
    </MemoryRouter>,
  );
}

let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  calls = [];
  assign = vi.fn();
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, assign } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("public LinkedIn connect page", () => {
  it("a valid link: who invited, to which workspace, the label, and Connect LinkedIn goes to the hosted page", async () => {
    stubFetch((_url, init) => (init.method === "POST" ? respond(200, { success: true, url: "https://account.unipile.test/hosted/xyz" }) : respond(200, BASE)));
    show();
    expect(await screen.findByRole("heading", { name: "Connect your LinkedIn account" })).toBeTruthy();
    expect(screen.getByText(/invited you to connect your LinkedIn account to/).textContent).toBe("Sam invited you to connect your LinkedIn account to Acme Sales.");
    expect(screen.getByText("For Priya")).toBeTruthy();
    expect(screen.getByText(/Your password is not shared with Sam/)).toBeTruthy();
    expect(calls[0].url).toBe(`https://api.test/api/v1/linkedin-connect/${TOKEN}`);

    await userEvent.click(screen.getByRole("button", { name: /Connect LinkedIn/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://account.unipile.test/hosted/xyz"));
    expect(calls[1].url).toBe(`https://api.test/api/v1/linkedin-connect/${TOKEN}/start`);
    expect(calls[1].init.method).toBe("POST");
    expect((screen.getByRole("button", { name: /Opening LinkedIn sign-in/ }) as HTMLButtonElement).disabled).toBe(true);
    // No session goes out on a public link.
    expect(calls.every((c) => c.init.credentials === "omit")).toBe(true);
    expect(calls.every((c) => !JSON.stringify(c.init.headers ?? {}).toLowerCase().includes("authorization"))).toBe(true);
  });

  it("an unknown link says it is not valid", async () => {
    stubFetch(() => respond(404, { success: false, error: { code: "not_found" } }));
    show();
    expect(await screen.findByRole("heading", { name: "This link is not valid" })).toBeTruthy();
    expect(screen.getByText("Ask the person who sent it for a new one.")).toBeTruthy();
  });

  it("an expired link says so and asks for a new one", async () => {
    stubFetch(() => respond(200, { ...BASE, status: "expired" }));
    show();
    expect(await screen.findByRole("heading", { name: "This link has expired" })).toBeTruthy();
    expect(screen.getByText(/Ask the person who sent it for a new link/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Connect LinkedIn/ })).toBeNull();
  });

  it("a link already used when Connect is pressed (410 used) shows the used state", async () => {
    stubFetch((_url, init) => (init.method === "POST" ? respond(410, { success: false, error: { code: "used", message: "Used" } }) : respond(200, BASE)));
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Connect LinkedIn/ }));
    expect(await screen.findByRole("heading", { name: "This link was already used" })).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });

  it("start unavailable (503) shows the server's neutral message and keeps the button", async () => {
    stubFetch((_url, init) => (init.method === "POST" ? respond(503, { success: false, error: { code: "unavailable", message: "Connecting is not available right now. Try again in a few minutes." } }) : respond(200, BASE)));
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Connect LinkedIn/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Connecting is not available right now. Try again in a few minutes.");
    expect((screen.getByRole("button", { name: /Connect LinkedIn/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("back from LinkedIn (step=done): finishing, then connected once the server says so", async () => {
    let gets = 0;
    stubFetch(() => {
      gets += 1;
      return respond(200, gets < 3 ? { ...BASE, status: "opened" } : { ...BASE, status: "connected", account_name: "Priya Sharma" });
    });
    show("?step=done", { pollMs: 20, pollTimeoutMs: 5_000 });
    expect(await screen.findByRole("heading", { name: "Finishing the connection…" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Connected" }, { timeout: 3_000 })).toBeTruthy();
    expect(screen.getByText(/is now connected to/).textContent).toBe("Priya Sharma is now connected to Acme Sales. You can close this tab.");
    expect(gets).toBe(3);
  });

  it("back from LinkedIn (step=done): refused shows the generic refusal", async () => {
    let gets = 0;
    stubFetch(() => {
      gets += 1;
      return respond(200, gets < 2 ? { ...BASE, status: "opened" } : { ...BASE, status: "refused" });
    });
    show("?step=done", { pollMs: 20, pollTimeoutMs: 5_000 });
    expect(await screen.findByRole("heading", { name: "Could not connect this account" }, { timeout: 3_000 })).toBeTruthy();
    expect(screen.getByText("This LinkedIn account could not be connected here. The person who sent the link can see why.")).toBeTruthy();
  });

  it("back from LinkedIn (step=done): still waiting after the time limit says it is taking longer", async () => {
    stubFetch(() => respond(200, { ...BASE, status: "opened" }));
    show("?step=done", { pollMs: 20, pollTimeoutMs: 120 });
    expect(await screen.findByRole("heading", { name: "Still finishing" }, { timeout: 3_000 })).toBeTruthy();
    expect(screen.getByText(/This is taking longer than usual\. You can close this tab; the person who sent the link will see when it is connected\./)).toBeTruthy();
  });

  it("sign-in did not finish (step=failed): says so and Try again starts again", async () => {
    stubFetch((_url, init) => (init.method === "POST" ? respond(200, { success: true, url: "https://account.unipile.test/hosted/again" }) : respond(200, { ...BASE, status: "opened" })));
    show("?step=failed");
    expect(await screen.findByRole("heading", { name: "LinkedIn sign-in did not finish" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://account.unipile.test/hosted/again"));
  });

  it("a network failure offers Try again", async () => {
    let n = 0;
    stubFetch(() => {
      n += 1;
      return n === 1 ? Promise.reject(new TypeError("Failed to fetch")) : respond(200, BASE);
    });
    show();
    expect(await screen.findByRole("heading", { name: "Could not load this page" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Connect your LinkedIn account" })).toBeTruthy();
  });
});
