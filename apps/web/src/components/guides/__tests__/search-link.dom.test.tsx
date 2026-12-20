// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { useMemo, useState } from "react";
import { GUIDES } from "@/content/guides";
import { searchGuides } from "@/lib/guides/search";
import { GuideLink } from "../GuideLink";
import { SearchBox, SearchResults } from "../GuideSearch";

afterEach(cleanup);

function Harness({ onAsk }: { onAsk?: () => void }) {
  const [q, setQ] = useState("");
  const hits = useMemo(() => searchGuides(GUIDES, q), [q]);
  return (
    <MemoryRouter>
      <SearchBox value={q} onChange={setQ} />
      {q.trim() ? <SearchResults hits={hits} query={q} onClear={() => setQ("")} onAsk={onAsk} /> : <p>topics</p>}
    </MemoryRouter>
  );
}

describe("search on the hub", () => {
  it("filters as you type and links to the guide, with the place the words were found", async () => {
    render(<Harness />);
    await userEvent.type(screen.getByRole("searchbox", { name: "Search the guides" }), "snooze");
    const link = await screen.findByRole("link", { name: /Handle replies in the Inbox/ });
    expect(link.getAttribute("href")).toBe("/guides/handle-replies");
    expect(link.textContent).toMatch(/snooze/i);
    expect(screen.getByRole("status").textContent).toMatch(/guides? match/);
  });

  it("shows a designed empty state with a way out, and offers Pluto when it can", async () => {
    const onAsk = vi.fn();
    render(<Harness onAsk={onAsk} />);
    await userEvent.type(screen.getByRole("searchbox"), "kubernetes");
    expect(await screen.findByText(/No guide mentions "kubernetes"/)).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Ask Pluto" }));
    expect(onAsk).toHaveBeenCalled();
    const clears = screen.getAllByRole("button", { name: "Clear the search" });
    await userEvent.click(clears[clears.length - 1]!);
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("topics")).not.toBeNull();
  });

  it("Escape clears the search", async () => {
    render(<Harness />);
    const box = screen.getByRole("searchbox") as HTMLInputElement;
    await userEvent.type(box, "booking");
    expect(box.value).toBe("booking");
    await userEvent.keyboard("{Escape}");
    expect(box.value).toBe("");
  });
});

describe("GuideLink", () => {
  function Where() { return <span data-testid="where">{useLocation().pathname}</span>; }
  it("is a link to the guide that you can reach by keyboard and that navigates", async () => {
    render(
      <MemoryRouter initialEntries={["/campaigns"]}>
        <GuideLink slug="launch-first-campaign" />
        <Routes><Route path="*" element={<Where />} /></Routes>
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "Guide: Launch your first campaign" });
    expect(link.getAttribute("href")).toBe("/guides/launch-first-campaign");
    await userEvent.tab();
    expect(document.activeElement).toBe(link);
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("where").textContent).toBe("/guides/launch-first-campaign");
  });
  it("the icon variant works inside a header with no tooltip provider around it", () => {
    render(<MemoryRouter><GuideLink slug="handle-replies" variant="icon" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Guide: Handle replies in the Inbox" })).not.toBeNull();
  });
});
