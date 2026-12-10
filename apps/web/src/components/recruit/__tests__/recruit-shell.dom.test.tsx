// @vitest-environment jsdom
/**
 * The Recruit suite shell in the browser: the switcher with three suites, the gate (loading shows the loader, off sends the person to Today, on renders
 * the page), the chips input (Enter and comma add, duplicates ignored, Backspace removes) and the reject dialog (a reason is required). The API is a
 * recorder; nothing reaches a server.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { stubDom } from "@/components/funding/__tests__/dom-stubs";

const api = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("@/lib/api/recruit-api", async (orig) => ({ ...(await orig<any>()), recruitApi: { status: api.status } }));
const ws = vi.hoisted(() => ({ id: "ws-1" as string | null }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: ws.id }) }));
vi.mock("@/components/PageLoader", () => ({ PageLoader: () => <div>loader</div> }));

import { SidebarProvider } from "@/components/ui/sidebar";
import { SuiteSwitcher } from "@/components/funding/SuiteSwitcher";
import { RecruitGate } from "@/components/recruit/RecruitGate";
import { ChipsInput } from "@/components/recruit/RecruitBits";
import { RejectDialog } from "@/components/recruit/RejectDialog";

function gate(at = "/recruit") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/" element={<div>today page</div>} />
          <Route path="/recruit" element={<RecruitGate><div>jobs page</div></RecruitGate>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.status.mockReset();
  ws.id = "ws-1";
});
beforeAll(() => stubDom());
afterEach(cleanup);

describe("switcher", () => {
  it("lists the suites it is given in the menu, marks the current one and reports a pick of another", async () => {
    const onChange = vi.fn();
    render(<SidebarProvider><SuiteSwitcher suite="recruit" onChange={onChange} suites={["outreach", "funding", "recruit"]} /></SidebarProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Suite: Recruit. Change suite" }));
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((i) => i.querySelector("span")?.textContent)).toEqual(["Outreach", "Funding", "Recruit"]);
    expect(screen.getByRole("menuitemradio", { name: /Recruit/ }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Recruit/ }));
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Suite: Recruit. Change suite" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Outreach/ }));
    expect(onChange).toHaveBeenCalledWith("outreach");
  });
  it("without the suites prop it is the two-suite switcher it always was", async () => {
    render(<SidebarProvider><SuiteSwitcher suite="outreach" onChange={() => {}} /></SidebarProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Suite: Outreach. Change suite" }));
    expect((await screen.findAllByRole("menuitemradio")).map((i) => i.querySelector("span")?.textContent)).toEqual(["Outreach", "Funding"]);
  });
});

describe("gate", () => {
  it("off: Today", async () => {
    api.status.mockResolvedValue({ enabled: false });
    gate();
    await waitFor(() => expect(screen.getByText("today page")).toBeTruthy());
  });
  it("a failed answer counts as off", async () => {
    api.status.mockRejectedValue(new Error("boom"));
    gate();
    await waitFor(() => expect(screen.getByText("today page")).toBeTruthy());
  });
  it("on: the page; while loading: the loader", async () => {
    let resolve!: (v: { enabled: boolean }) => void;
    api.status.mockReturnValue(new Promise((r) => { resolve = r; }));
    gate();
    expect(screen.getByText("loader")).toBeTruthy();
    resolve({ enabled: true });
    await waitFor(() => expect(screen.getByText("jobs page")).toBeTruthy());
  });
});

function Chips() {
  const [v, setV] = useState<string[]>(["Go"]);
  return <ChipsInput label="Add a skill" value={v} onChange={setV} max={4} />;
}

describe("chips input", () => {
  it("adds on Enter and comma, ignores duplicates, removes with the cross and Backspace, stops at the maximum", async () => {
    render(<Chips />);
    const input = screen.getByRole("textbox", { name: "Add a skill" });
    await userEvent.type(input, "Rust{Enter}go{Enter}SQL, Kafka,");
    expect(screen.getAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label"))).toEqual(["Remove Go", "Remove Rust", "Remove SQL", "Remove Kafka"]);
    expect((input as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Remove Rust" }));
    expect(screen.queryByRole("button", { name: "Remove Rust" })).toBeNull();
    await userEvent.type(input, "{Backspace}");
    expect(screen.queryByRole("button", { name: "Remove Kafka" })).toBeNull();
  });
});

describe("reject dialog", () => {
  it("needs a reason and reports it", async () => {
    const onConfirm = vi.fn();
    render(<RejectDialog open who="Ada Stone" onCancel={() => {}} onConfirm={onConfirm} />);
    const reject = screen.getByRole("button", { name: "Reject" });
    expect((reject as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: "Salary expectations" }));
    expect(screen.getByRole("radio", { name: "Salary expectations" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(reject);
    expect(onConfirm).toHaveBeenCalledWith("salary");
  });
});
